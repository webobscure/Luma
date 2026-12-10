use cpal::{
    traits::{DeviceTrait, HostTrait, StreamTrait},
    FromSample, Sample, SampleFormat, SizedSample, Stream, StreamConfig,
};
use serde_json::{json, Value};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

type Result<T> = std::result::Result<T, String>;
type Reply<T> = mpsc::SyncSender<Result<T>>;
enum Request {
    Devices(Reply<Value>),
    Start(String, String, Arc<AtomicBool>, Reply<()>),
    Stop(String, Reply<Vec<u8>>),
    Cancel(String),
    Quit,
}
pub struct CapturePort {
    sender: mpsc::Sender<Request>,
}
struct Buffer {
    samples: Vec<f32>,
    error: Option<String>,
}
struct Capture {
    id: String,
    stream: Stream,
    rate: u32,
    data: Arc<Mutex<Buffer>>,
    recording: Arc<AtomicBool>,
}
impl CapturePort {
    pub fn new(fixture: Option<Vec<u8>>, level: impl Fn(f32) + Send + Sync + 'static) -> Self {
        let (sender, receiver) = mpsc::channel();
        let level: Arc<dyn Fn(f32) + Send + Sync> = Arc::new(level);
        thread::Builder::new()
            .name("luma-audio".into())
            .spawn(move || {
                let mut capture: Option<Capture> = None;
                let mut fixture_session = None;
                while let Ok(request) = receiver.recv() {
                    match request {
                        Request::Devices(reply) => {
                            let _ = reply.send(devices());
                        }
                        Request::Start(id, device, alive, reply) => {
                            if fixture.is_some() {
                                std::thread::sleep(Duration::from_millis(100));
                                if alive.load(Ordering::Acquire) && fixture_session.is_none() {
                                    fixture_session = Some(id);
                                    let _ = reply.send(Ok(()));
                                } else {
                                    let _ =
                                        reply.send(Err("Fixture capture cancelled or busy".into()));
                                }
                                continue;
                            }
                            if !alive.load(Ordering::Acquire) {
                                let _ = reply.send(Err("Capture cancelled".into()));
                                continue;
                            }
                            if capture.is_some() {
                                let _ = reply.send(Err("Microphone is already recording".into()));
                                continue;
                            }
                            match start(id, device, Arc::clone(&level)) {
                                Ok(active) => {
                                    if alive.load(Ordering::Acquire) {
                                        capture = Some(active);
                                        let _ = reply.send(Ok(()));
                                    } else {
                                        drop(active);
                                        let _ = reply.send(Err("Capture cancelled".into()));
                                    }
                                }
                                Err(error) => {
                                    let _ = reply.send(Err(error));
                                }
                            }
                        }
                        Request::Stop(id, reply) => {
                            if let Some(bytes) = fixture.as_ref() {
                                if fixture_session.as_ref() == Some(&id) {
                                    fixture_session = None;
                                    let _ = reply.send(Ok(bytes.clone()));
                                } else {
                                    let _ = reply.send(Err("Stale fixture capture".into()));
                                }
                                continue;
                            }
                            if !capture.as_ref().is_some_and(|c| c.id == id) {
                                let _ = reply.send(Err("Stale microphone session".into()));
                                continue;
                            }
                            let active = capture.take().unwrap();
                            active.recording.store(false, Ordering::Release);
                            let _ = active.stream.pause();
                            drop(active.stream);
                            let result = (|| {
                                let mut buffer =
                                    active.data.lock().map_err(|_| "Audio buffer unavailable")?;
                                if let Some(error) = buffer.error.take() {
                                    return Err(error);
                                }
                                let samples = std::mem::take(&mut buffer.samples);
                                let resampled = resample(&samples, active.rate, 16000);
                                Ok(resampled.into_iter().flat_map(f32::to_le_bytes).collect())
                            })();
                            let _ = reply.send(result);
                            level(0.0);
                        }
                        Request::Cancel(id) => {
                            if fixture_session.as_ref() == Some(&id) {
                                fixture_session = None;
                            }
                            if capture.as_ref().is_some_and(|c| c.id == id) {
                                let active = capture.take().unwrap();
                                active.recording.store(false, Ordering::Release);
                                drop(active.stream);
                                level(0.0);
                            }
                        }
                        Request::Quit => break,
                    }
                }
            })
            .expect("Start audio worker");
        Self { sender }
    }
    pub fn devices(&self) -> Result<Value> {
        self.request(Request::Devices)
    }
    pub fn start(&self, id: String, device: String, alive: Arc<AtomicBool>) -> Result<()> {
        self.request(|reply| Request::Start(id, device, alive, reply))
    }
    pub fn stop(&self, id: String) -> Result<Vec<u8>> {
        self.request(|reply| Request::Stop(id, reply))
    }
    pub fn cancel(&self, id: String) {
        let _ = self.sender.send(Request::Cancel(id));
    }
    fn request<T>(&self, make: impl FnOnce(Reply<T>) -> Request) -> Result<T> {
        let (tx, rx) = mpsc::sync_channel(1);
        self.sender
            .send(make(tx))
            .map_err(|_| "Audio worker stopped")?;
        rx.recv_timeout(Duration::from_secs(12))
            .map_err(|_| "Microphone did not respond")?
    }
}
impl Drop for CapturePort {
    fn drop(&mut self) {
        let _ = self.sender.send(Request::Quit);
    }
}
fn devices() -> Result<Value> {
    let host = cpal::default_host();
    let devices = host.input_devices().map_err(|e| e.to_string())?;
    Ok(json!(devices.filter_map(|device|Some(json!({"id":device.id().ok()?.to_string(),"label":device.description().ok()?.name(),"available":true}))).collect::<Vec<_>>()))
}
fn start(id: String, selected: String, level: Arc<dyn Fn(f32) + Send + Sync>) -> Result<Capture> {
    let host = cpal::default_host();
    let device = if selected.is_empty() {
        host.default_input_device()
    } else {
        selected.parse().ok().and_then(|id| host.device_by_id(&id))
    }
    .ok_or("Микрофон не найден. Выберите доступное устройство.")?;
    let config = device.default_input_config().map_err(|e| e.to_string())?;
    let rate = config.sample_rate();
    let data = Arc::new(Mutex::new(Buffer {
        samples: Vec::with_capacity(rate as usize * 10),
        error: None,
    }));
    let recording = Arc::new(AtomicBool::new(true));
    let stream_config: StreamConfig = config.into();
    let stream = match config.sample_format() {
        SampleFormat::F32 => build::<f32>(&device, &stream_config, &data, &recording, level),
        SampleFormat::I16 => build::<i16>(&device, &stream_config, &data, &recording, level),
        SampleFormat::I32 => build::<i32>(&device, &stream_config, &data, &recording, level),
        SampleFormat::U16 => build::<u16>(&device, &stream_config, &data, &recording, level),
        other => return Err(format!("Unsupported microphone format: {other}")),
    }?;
    stream.play().map_err(|e| e.to_string())?;
    Ok(Capture {
        id,
        stream,
        rate,
        data,
        recording,
    })
}
fn build<T: SizedSample + Copy>(
    device: &cpal::Device,
    config: &StreamConfig,
    data: &Arc<Mutex<Buffer>>,
    recording: &Arc<AtomicBool>,
    level: Arc<dyn Fn(f32) + Send + Sync>,
) -> Result<Stream>
where
    f32: FromSample<T>,
{
    let channels = config.channels as usize;
    let limit = config.sample_rate as usize * 900;
    let data = Arc::clone(data);
    let errors = Arc::clone(&data);
    let recording = Arc::clone(recording);
    let mut last_level = Instant::now();
    device
        .build_input_stream(
            *config,
            move |input: &[T], _| {
                if !recording.load(Ordering::Acquire) {
                    return;
                }
                let Ok(mut buffer) = data.lock() else { return };
                if !recording.load(Ordering::Acquire) {
                    return;
                }
                if buffer.samples.len() + input.len() / channels > limit {
                    buffer.error = Some("Recording exceeds the 15 minute limit".into());
                    recording.store(false, Ordering::Release);
                    return;
                }
                let mut sum = 0.0f32;
                for frame in input.chunks(channels) {
                    let mono = frame
                        .iter()
                        .map(|sample| f32::from_sample(*sample))
                        .sum::<f32>()
                        / channels as f32;
                    let mono = if mono.is_finite() { mono } else { 0.0 };
                    buffer.samples.push(mono);
                    sum += mono * mono;
                }
                drop(buffer);
                if last_level.elapsed() >= Duration::from_millis(33) {
                    last_level = Instant::now();
                    level(
                        (sum / (input.len() / channels).max(1) as f32)
                            .sqrt()
                            .mul_add(4.0, 0.0)
                            .min(1.0),
                    );
                }
            },
            move |error| {
                if matches!(
                    error.kind(),
                    cpal::ErrorKind::Xrun | cpal::ErrorKind::RealtimeDenied
                ) {
                    return;
                }
                if let Ok(mut buffer) = errors.lock() {
                    buffer.error = Some(error.to_string());
                }
            },
            None,
        )
        .map_err(|e| e.to_string())
}
/// Windowed-sinc conversion avoids the aliasing of the former linear downsampler.
pub fn resample(input: &[f32], source: u32, target: u32) -> Vec<f32> {
    if input.is_empty() {
        return vec![];
    }
    if source == target {
        return input.to_vec();
    }
    let ratio = source as f64 / target as f64;
    let count = (input.len() as f64 / ratio).round() as usize;
    let cutoff = (1.0 / ratio).min(1.0) * 0.94;
    let mut output = Vec::with_capacity(count);
    let phases: Vec<[f64; 32]> = (0..512)
        .map(|phase| {
            let fraction = phase as f64 / 512.0;
            let mut weights = [0.0; 32];
            for (tap, weight) in weights.iter_mut().enumerate() {
                let x = tap as f64 - 15.0 - fraction;
                let angle = std::f64::consts::PI * x * cutoff;
                let sinc = if angle.abs() < 1e-10 {
                    1.0
                } else {
                    angle.sin() / angle
                };
                let window = 0.42
                    + 0.5 * (std::f64::consts::PI * x / 16.0).cos()
                    + 0.08 * (2.0 * std::f64::consts::PI * x / 16.0).cos();
                *weight = sinc * cutoff * window;
            }
            weights
        })
        .collect();
    for index in 0..count {
        let position = index as f64 * ratio;
        let center = position.floor() as isize;
        let weights = &phases[((position - center as f64) * 512.0) as usize % 512];
        let mut sum = 0.0;
        let mut total = 0.0;
        for (tap, weight) in weights.iter().enumerate() {
            let point = (center + tap as isize - 15).clamp(0, input.len() as isize - 1) as usize;
            sum += input[point] as f64 * weight;
            total += weight;
        }
        output.push((sum / total) as f32);
    }
    output
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn downsampling_preserves_duration_and_rejects_high_frequency_aliases() {
        let wave = |hz: f64| {
            (0..48000)
                .map(|i| (2.0 * std::f64::consts::PI * hz * i as f64 / 48000.0).sin() as f32)
                .collect::<Vec<_>>()
        };
        let low = resample(&wave(1000.0), 48000, 16000);
        let high = resample(&wave(12000.0), 48000, 16000);
        assert_eq!(low.len(), 16000);
        let energy = |x: &[f32]| {
            x[64..x.len() - 64].iter().map(|v| v * v).sum::<f32>() / (x.len() - 128) as f32
        };
        assert!(energy(&low) > 0.45);
        assert!(energy(&high) < 0.01);
    }
}
