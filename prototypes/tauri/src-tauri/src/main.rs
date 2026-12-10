#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use serde::Deserialize;
use serde_json::{json, Value};
use std::{fs, io::{BufRead, BufReader, Write}, path::PathBuf, process::{Child, ChildStdin, ChildStdout, Command, Stdio}, sync::{Arc, Mutex, atomic::{AtomicU64, Ordering}}, time::Instant};

#[derive(Clone, Deserialize)]
#[serde(rename_all="camelCase")]
struct Config { report_dir: PathBuf, fixture_dir: PathBuf, helper_dir: PathBuf, #[serde(default)] auto_run: bool }
struct Helper { child: Child, input: ChildStdin, output: BufReader<ChildStdout>, prefix: &'static str, next_id: u64 }
impl Helper {
    fn start(binary: PathBuf, args: &[&str], prefix: &'static str) -> Result<Self,String> {
        let mut child=Command::new(binary).args(args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().map_err(|e|e.to_string())?;
        let input=child.stdin.take().ok_or("No stdin")?;
        let output=BufReader::new(child.stdout.take().ok_or("No stdout")?);
        let mut helper=Self { child, input, output, prefix, next_id: 0 };
        let ready=helper.read()?;
        if ready.get("event").and_then(Value::as_str)!=Some("ready") { return Err("Helper was not ready".into()); }
        Ok(helper)
    }
    fn read(&mut self)->Result<Value,String> {
        loop {
            let mut line=String::new();
            if self.output.read_line(&mut line).map_err(|e|e.to_string())?==0 { return Err("Helper exited".into()); }
            if let Some(data)=line.trim().strip_prefix(self.prefix) {
                let value:Value=serde_json::from_str(data).map_err(|e|e.to_string())?;
                if let Some(error)=value.get("error") { return Err(error.to_string()); }
                return Ok(value);
            }
        }
    }
    fn request(&mut self,mut value:Value)->Result<Value,String> {
        self.next_id+=1;let id=self.next_id.to_string(); value["id"]=json!(id);
        writeln!(self.input,"{}",value).map_err(|e|e.to_string())?;
        self.input.flush().map_err(|e|e.to_string())?;
        let response=self.read()?;
        if response.get("id").and_then(Value::as_str)!=Some(&id) { return Err("Unexpected helper response ID".into()); }
        Ok(response)
    }
}
impl Drop for Helper { fn drop(&mut self){let _=self.child.kill();let _=self.child.wait();} }
struct Engine { config:Config, input:Mutex<Option<Helper>>, asr:Mutex<Option<Helper>>, sequence:AtomicU64 }
impl Engine {
    fn command(&self,command:&str,payload:Value)->Result<Value,String> {
        match command {
            "config"=>Ok(json!({"autoRun":self.config.auto_run,"backend":"Tauri + Rust"})),
            "ready"=>{self.write("ready.json",&json!({"pid":std::process::id()}))?;Ok(json!(true))},
            "should_start"=>Ok(json!(self.config.report_dir.join("go").exists())),
            "samples"=>{
                let fixture=payload["fixture"].as_str().ok_or("Missing fixture")?;
                if fixture!="russian" && fixture!="english" { return Err("Unknown fixture".into()); }
                let data=fs::read(self.config.fixture_dir.join(format!("{fixture}.wav"))).map_err(|e|e.to_string())?;
                Ok(json!(read_wav(&data)?))
            },
            "context"=>{
                let start=Instant::now();let mut guard=self.input.lock().map_err(|e|e.to_string())?;
                if guard.is_none() { *guard=Some(Helper::start(self.config.helper_dir.join("cure-voicer-input"),&["serve"],"CVINPUT:")?); }
                let context=guard.as_mut().unwrap().request(json!({"type":"keyboard-context"}))?;
                // Return only a duration; never persist foreground application identity.
                if context.get("context").is_none(){return Err("Missing context response".into());}
                Ok(json!({"elapsedMs":start.elapsed().as_secs_f64()*1000.0}))
            },
            "transcribe"=>{
                let start=Instant::now();
                let samples:Vec<f32>=serde_json::from_value(payload["samples"].clone()).map_err(|e|e.to_string())?;
                if samples.is_empty() || samples.len()>16000*120 { return Err("Invalid audio duration".into()); }
                let number=self.sequence.fetch_add(1,Ordering::Relaxed);
                let path=self.config.report_dir.join(format!("lab-{number}.wav"));
                let wav=encode_wav(&samples);fs::write(&path,wav).map_err(|e|e.to_string())?;
                let prepared=start.elapsed().as_secs_f64()*1000.0;
                let result=(|| {
                    let mut guard=self.asr.lock().map_err(|e|e.to_string())?;
                    if guard.is_none(){*guard=Some(Helper::start(self.config.helper_dir.join("cure-voicer-asr"),&[],"CVJSON:")?);}
                    let infer=Instant::now();
                    let response=guard.as_mut().unwrap().request(json!({"type":"transcribe","audioPath":path}))?;
                    Ok(json!({"text":response["text"],"asrMs":infer.elapsed().as_secs_f64()*1000.0,"prepareMs":prepared,"backendMs":start.elapsed().as_secs_f64()*1000.0}))
                })();
                let _=fs::remove_file(path);result
            },
            "report"=>{self.write("complete.json",&payload)?;Ok(json!(true))},
            _=>Err("Unknown command".into())
        }
    }
    fn write(&self,name:&str,value:&Value)->Result<(),String>{
        fs::create_dir_all(&self.config.report_dir).map_err(|e|e.to_string())?;
        let temp=self.config.report_dir.join(format!("{name}.tmp"));
        fs::write(&temp,serde_json::to_vec_pretty(value).unwrap()).map_err(|e|e.to_string())?;
        fs::rename(temp,self.config.report_dir.join(name)).map_err(|e|e.to_string())
    }
}
fn read_wav(data:&[u8])->Result<Vec<f32>,String>{
    if data.len()<44 || &data[0..4]!=b"RIFF" || &data[8..12]!=b"WAVE" {return Err("Invalid WAV".into());}
    let mut pos=12;let mut valid=false;
    while pos+8<=data.len(){
        let size=u32::from_le_bytes(data[pos+4..pos+8].try_into().unwrap()) as usize;
        let start=pos+8;let end=start.checked_add(size).ok_or("Invalid WAV length")?;
        if end>data.len(){return Err("Truncated WAV".into());}
        if &data[pos..pos+4]==b"fmt " && size>=16 {
            valid=u16::from_le_bytes(data[start..start+2].try_into().unwrap())==1 && u16::from_le_bytes(data[start+2..start+4].try_into().unwrap())==1 && u32::from_le_bytes(data[start+4..start+8].try_into().unwrap())==16000 && u16::from_le_bytes(data[start+14..start+16].try_into().unwrap())==16;
        }
        if &data[pos..pos+4]==b"data" {if !valid{return Err("Expected mono 16 kHz PCM16".into());} return Ok(data[start..end].chunks_exact(2).map(|p|i16::from_le_bytes([p[0],p[1]]) as f32/32768.0).collect());}
        pos=end+(size%2);
    }Err("No WAV samples".into())
}
fn encode_wav(samples:&[f32])->Vec<u8>{
    let count=(samples.len()*2) as u32;let mut out=Vec::with_capacity(44+count as usize);
    out.extend(b"RIFF");out.extend((36+count).to_le_bytes());out.extend(b"WAVEfmt ");out.extend(16u32.to_le_bytes());out.extend(1u16.to_le_bytes());out.extend(1u16.to_le_bytes());out.extend(16000u32.to_le_bytes());out.extend(32000u32.to_le_bytes());out.extend(2u16.to_le_bytes());out.extend(16u16.to_le_bytes());out.extend(b"data");out.extend(count.to_le_bytes());
    for value in samples{let v=if value.is_finite(){value.clamp(-1.0,1.0)}else{0.0};let pcm=if v<0.0{v*32768.0}else{v*32767.0};out.extend((pcm.round() as i16).to_le_bytes());}out
}
#[tauri::command]
async fn lab(command:String,payload:Value,engine:tauri::State<'_,Arc<Engine>>)->Result<Value,String>{
    // The command is async; the blocking helper protocol remains outside the WebView thread.
    let engine=Arc::clone(engine.inner());
    tauri::async_runtime::spawn_blocking(move|| engine.command(&command,payload)).await.map_err(|e|e.to_string())?
}
fn main(){
    let config:Config=if let Ok(path)=std::env::var("LUMA_LAB_CONFIG") {
        serde_json::from_slice(&fs::read(path).expect("Read lab configuration")).expect("Valid lab configuration")
    } else {
        let project=PathBuf::from(env!("CARGO_MANIFEST_DIR")).ancestors().nth(3).unwrap().to_path_buf();
        let cache=project.join(".performance-cache");
        Config { report_dir:cache.join("manual-lab"),fixture_dir:cache.join("fixtures"),helper_dir:cache.join("native"),auto_run:false }
    };
    tauri::Builder::default().manage(Arc::new(Engine{config,input:Mutex::new(None),asr:Mutex::new(None),sequence:AtomicU64::new(0)}))
        .invoke_handler(tauri::generate_handler![lab]).run(tauri::generate_context!()).expect("Run Luma Rust Lab");
}
#[cfg(test)]
mod tests{use super::*;
#[test]fn pcm_roundtrip(){let values=vec![-1.0,0.0,0.5,1.0];let decoded=read_wav(&encode_wav(&values)).unwrap();for(a,b)in values.iter().zip(decoded){assert!((a-b).abs()<0.00004);}}
#[test]fn invalid_wav_is_rejected(){assert!(read_wav(b"not audio").is_err());}
}
