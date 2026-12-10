pub const SAMPLE_RATE: usize = 16_000;
pub const MAX_RECORDING_BYTES: usize = SAMPLE_RATE * 60 * 15 * 4;

/// Existing renderer sends little-endian Float32 PCM; never deserialize samples
/// through a JSON array in the production IPC path.
pub fn pcm32_to_wav(pcm: &[u8]) -> Result<Vec<u8>, String> {
    if pcm.is_empty() || !pcm.len().is_multiple_of(4) || pcm.len() > MAX_RECORDING_BYTES {
        return Err("Invalid PCM recording length".into());
    }
    let data_size = (pcm.len() / 2) as u32;
    let mut wav = Vec::with_capacity(44 + data_size as usize);
    wav.extend(b"RIFF");
    wav.extend((36 + data_size).to_le_bytes());
    wav.extend(b"WAVEfmt ");
    wav.extend(16u32.to_le_bytes());
    wav.extend(1u16.to_le_bytes());
    wav.extend(1u16.to_le_bytes());
    wav.extend((SAMPLE_RATE as u32).to_le_bytes());
    wav.extend(32_000u32.to_le_bytes());
    wav.extend(2u16.to_le_bytes());
    wav.extend(16u16.to_le_bytes());
    wav.extend(b"data");
    wav.extend(data_size.to_le_bytes());
    for bytes in pcm.as_chunks::<4>().0 {
        let value = f32::from_le_bytes(*bytes);
        let value = if value.is_finite() {
            value.clamp(-1.0, 1.0)
        } else {
            0.0
        };
        let scale = if value < 0.0 { 32768.0 } else { 32767.0 };
        wav.extend(((value * scale).round() as i16).to_le_bytes());
    }
    Ok(wav)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn encodes_clipping_and_nonfinite_samples_without_wrapping() {
        let pcm: Vec<u8> = [-2.0f32, -1.0, 0.0, 1.0, 2.0, f32::NAN]
            .iter()
            .flat_map(|x| x.to_le_bytes())
            .collect();
        let wav = pcm32_to_wav(&pcm).unwrap();
        assert_eq!(&wav[..4], b"RIFF");
        let values: Vec<i16> = wav[44..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|p| i16::from_le_bytes(*p))
            .collect();
        assert_eq!(values, [-32768, -32768, 0, 32767, 32767, 0]);
    }
    #[test]
    fn rejects_partial_float_and_empty_recording() {
        assert!(pcm32_to_wav(&[]).is_err());
        assert!(pcm32_to_wav(&[0; 3]).is_err());
    }
}
