//! The native host owns every microphone and recognition session. The WebView
//! only observes snapshots; hiding or suspending it cannot delay key release.
use crate::{Backend, ENGINE};
use luma_core::{audio::pcm32_to_wav, game_guard::ApplicationContext, text};
use serde_json::{json, Value};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Instant,
};
use tauri::{Emitter, Manager};
pub struct NativeSession {
    pub id: String,
    pub started: Instant,
    pub phase: &'static str,
    pub stop_requested: bool,
    pub alive: Arc<AtomicBool>,
    pub context: ApplicationContext,
}
impl Backend {
    pub fn fixture_mode(&self) -> bool {
        self.smoke.as_ref().and_then(|s| s.scenario.as_deref()) == Some("native-lifecycle")
    }
    pub fn native_status(&self) -> Value {
        self.native_status.lock().unwrap().clone()
    }
    pub fn publish_recording(
        &self,
        app: &tauri::AppHandle,
        state: &str,
        id: Option<&str>,
        extra: Value,
    ) {
        let revision = self.state_revision.fetch_add(1, Ordering::AcqRel) + 1;
        let mut value = json!({"state":state,"sessionId":id,"revision":revision});
        if let Some(extra) = extra.as_object() {
            value.as_object_mut().unwrap().extend(extra.clone());
        }
        *self.native_status.lock().unwrap() = value.clone();
        let _ = app.emit("recording:native-status", value);
        let _ = app.emit("overlay:state", state);
        self.refresh_overlay(app, state);
    }
    pub fn refresh_overlay(&self, app: &tauri::AppHandle, state: &str) {
        if let Some(window) = app.get_webview_window("overlay") {
            let show = state != "idle"
                || self
                    .store()
                    .and_then(|s| s.preferences())
                    .map(|p| p["showOverlayWhenIdle"] == true)
                    .unwrap_or(false);
            if show {
                let _ = window.show();
            } else {
                let _ = window.hide();
            }
        }
    }
    pub async fn active_session(&self, id: &str) -> bool {
        self.native_session
            .lock()
            .await
            .as_ref()
            .is_some_and(|s| s.id == id && s.alive.load(Ordering::Acquire))
    }
    pub async fn start_native(self: &Arc<Self>, app: &tauri::AppHandle) -> Result<Value, String> {
        let preferences = self.store()?.preferences()?;
        if preferences["productMode"] == "keyboard" {
            return Err("Dictation is disabled in keyboard mode".into());
        }
        let id = uuid::Uuid::new_v4().to_string();
        let alive = Arc::new(AtomicBool::new(true));
        {
            let mut active = self.native_session.lock().await;
            if active.is_some() {
                return Ok(self.native_status());
            }
            *active = Some(NativeSession {
                id: id.clone(),
                started: Instant::now(),
                phase: "starting",
                stop_requested: false,
                alive: Arc::clone(&alive),
                context: ApplicationContext::default(),
            });
            self.publish_recording(app, "starting", Some(&id), Value::Null);
        }
        let backend = Arc::clone(self);
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let result: Result<(), String> = async {
                let permission = if backend.fixture_mode() {
                    Ok(true)
                } else {
                    crate::macos::request_microphone().await
                };
                let context = backend.context().await;
                if !permission? {
                    return Err(
                        "Доступ к микрофону не разрешён. Включите Luma в Системных настройках."
                            .into(),
                    );
                }
                if !backend.active_session(&id).await {
                    return Ok(());
                }
                let port = Arc::clone(&backend.capture);
                let device = preferences["microphoneId"]
                    .as_str()
                    .unwrap_or("")
                    .to_string();
                let capture_id = id.clone();
                let capture_alive = Arc::clone(&alive);
                tokio::task::spawn_blocking(move || port.start(capture_id, device, capture_alive))
                    .await
                    .map_err(|e| e.to_string())??;
                let stop = {
                    let mut active = backend.native_session.lock().await;
                    let Some(session) = active
                        .as_mut()
                        .filter(|s| s.id == id && s.alive.load(Ordering::Acquire))
                    else {
                        backend.capture.cancel(id.clone());
                        return Ok(());
                    };
                    session.context = context.unwrap_or_default();
                    session.phase = "recording";
                    session.started = Instant::now();
                    let stop = session.stop_requested;
                    backend.publish_recording(&app, "recording", Some(&id), Value::Null);
                    stop
                };
                if stop {
                    backend.stop_native(&app).await?;
                }
                Ok(())
            }
            .await;
            if let Err(error) = result {
                backend.fail_session(&app, &id, &error).await;
            }
        });
        Ok(self.native_status())
    }
    pub async fn toggle_native(self: &Arc<Self>, app: &tauri::AppHandle) -> Result<Value, String> {
        if self.native_session.lock().await.is_some() {
            self.stop_native(app).await
        } else {
            self.start_native(app).await
        }
    }
    pub async fn stop_native(self: &Arc<Self>, app: &tauri::AppHandle) -> Result<Value, String> {
        self.stop_native_for(app, None).await
    }
    pub async fn stop_native_for(
        self: &Arc<Self>,
        app: &tauri::AppHandle,
        expected: Option<&str>,
    ) -> Result<Value, String> {
        let (id, context, started, alive) = {
            let mut active = self.native_session.lock().await;
            let Some(session) = active.as_mut() else {
                return Ok(self.native_status());
            };
            if expected.is_some_and(|id| id != session.id) {
                return Ok(self.native_status());
            }
            match session.phase {
                "starting" => {
                    session.stop_requested = true;
                    return Ok(self.native_status());
                }
                "transcribing" => return Ok(self.native_status()),
                _ => {}
            }
            session.phase = "transcribing";
            self.publish_recording(app, "transcribing", Some(&session.id), Value::Null);
            (
                session.id.clone(),
                session.context.clone(),
                session.started,
                Arc::clone(&session.alive),
            )
        };
        let backend = Arc::clone(self);
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let result = backend
                .finish_native(&app, &id, context, started, alive)
                .await;
            match result {
                Ok(result) => {
                    let mut session = backend.native_session.lock().await;
                    if session.as_ref().is_some_and(|s| s.id == id) {
                        *session = None;
                        backend.publish_recording(
                            &app,
                            "idle",
                            Some(&id),
                            json!({"result":result}),
                        );
                    }
                }
                Err(error) => backend.fail_session(&app, &id, &error).await,
            }
        });
        Ok(self.native_status())
    }
    pub async fn cancel_native(&self, app: &tauri::AppHandle, id: Option<&str>) -> Value {
        let mut active = self.native_session.lock().await;
        if id.is_some_and(|id| !active.as_ref().is_some_and(|s| s.id == id)) {
            return self.native_status();
        }
        if let Some(session) = active.take() {
            session.alive.store(false, Ordering::Release);
            self.capture.cancel(session.id);
            if session.phase == "transcribing" {
                self.asr.interrupt();
                self.llm.interrupt();
            }
        }
        self.publish_recording(app, "idle", None, json!({"cancelled":true}));
        self.native_status()
    }
    async fn fail_session(&self, app: &tauri::AppHandle, id: &str, error: &str) {
        let mut active = self.native_session.lock().await;
        if active.as_ref().is_some_and(|s| s.id == id) {
            let session = active.take().unwrap();
            session.alive.store(false, Ordering::Release);
            self.capture.cancel(session.id);
            self.publish_recording(app, "error", Some(id), json!({"error":error}));
        }
    }
    async fn finish_native(
        &self,
        app: &tauri::AppHandle,
        id: &str,
        context: ApplicationContext,
        started: Instant,
        alive: Arc<AtomicBool>,
    ) -> Result<Value, String> {
        let port = Arc::clone(&self.capture);
        let capture_id = id.to_string();
        let bytes = tokio::task::spawn_blocking(move || port.stop(capture_id))
            .await
            .map_err(|e| e.to_string())??;
        self.require_session(id).await?;
        if bytes.len() < 4800 * 4 {
            return Err("Запись слишком короткая. Подержите клавишу и произнесите фразу.".into());
        }
        let duration = bytes.len() as u64 / 64;
        let preferences = self.store()?.preferences()?;
        let keep = preferences["keepRecordings"] == true;
        let directory = self.data_dir.join("recordings");
        tokio::fs::create_dir_all(&directory)
            .await
            .map_err(|e| e.to_string())?;
        let path = directory.join(format!("{}.wav", uuid::Uuid::new_v4()));
        tokio::fs::write(&path, pcm32_to_wav(&bytes)?)
            .await
            .map_err(|e| e.to_string())?;
        let result:Result<Value,String>=async{
   self.update_status(app,"loading",None);let response=self.asr.request(json!({"type":"transcribe","audioPath":path,"fixtureSequence":self.fixture_sequence.fetch_add(1,Ordering::AcqRel)+1})).await;
   if alive.load(Ordering::Acquire){self.update_status(app,if response.is_ok(){"ready"}else{"error"},response.as_ref().err().map(String::as_str));}
   let response=response?;self.require_session(id).await?;
   let raw=response["text"].as_str().ok_or("Missing transcript")?;let terms=self.store()?.vocabulary()?;
   let normalized=text::call("normalize",json!({"text":raw,"terms":terms}))?;let mut transcript=normalized.as_str().unwrap_or(raw).to_string();
   if preferences["smartCorrectionEnabled"]==true&&self.smart_status()["state"]=="ready"&&text::call("should-correct",json!({"text":raw,"normalized":transcript}))?==true{
    let prompt=text::call("correction-prompt",json!({"text":transcript,"preferredTerms":terms,"previousText":self.last_transcript.lock().unwrap().clone()}))?;
    if let Ok(Ok(response))=tokio::time::timeout(std::time::Duration::from_millis(2500),self.llm.request(json!({"prompt":prompt,"maxTokens":(transcript.chars().count()*2).clamp(64,768)}))).await{
     transcript=text::call("sanitize-correction",json!({"text":transcript,"output":response["text"]}))?.as_str().unwrap_or(&transcript).to_string();
    }else{
     self.llm.interrupt();self.smart_state(app,"downloaded",1.0,None);
     let worker=Arc::clone(app.state::<Arc<Backend>>().inner());let app=app.clone();
     tauri::async_runtime::spawn(async move{let _=worker.prepare_smart(&app).await;});
    }
   }
   self.require_session(id).await?;
   let integration=text::call("integration",json!({"context":context,"rules":preferences["integrationRules"]}))?;
   let command=text::call("voice-command",json!({"text":transcript,"configuration":preferences["voiceCommands"]}))?;
   if let Some(command)=command["commandId"].as_str(){
    match self.execute_voice(app,command,&context,&alive).await?{Some(replacement)=>transcript=replacement,None=>return Ok(json!({"recordingPath":"","transcript":"","engine":ENGINE,"latencyMs":started.elapsed().as_millis()as u64,"insertion":"skipped"}))}
   }
   self.require_session(id).await?;
   let configured=preferences["transformationPresetId"].as_str().unwrap_or("none");
   let preset=if integration["matchedRuleId"].is_string(){integration["transformationPresetId"].as_str().unwrap_or("none")}else if [json!("vscode"),json!("jetbrains")].contains(&integration["integrationId"]){"none"}else if configured!="none"{configured}else if preferences["smartCorrectionEnabled"]==true{integration["transformationPresetId"].as_str().unwrap_or("none")}else{"none"};
   if preset!="none"{if let Ok(transformed)=self.transform(app,&transcript,preset,None,None).await{transcript=transformed;}self.require_session(id).await?;}
   let insertion=if transcript.is_empty(){"skipped"}else{self.deliver_native(app,(raw,&transcript),&context,&preferences,&integration,&alive).await?};
   self.require_session(id).await?;
   if !transcript.is_empty(){*self.last_transcript.lock().unwrap()=transcript.clone();self.store()?.add_history(&transcript,duration,started.elapsed().as_millis()as u64,insertion)?;}
   Ok(json!({"recordingPath":if keep{path.to_string_lossy().to_string()}else{String::new()},"transcript":transcript,"engine":ENGINE,"latencyMs":started.elapsed().as_millis()as u64,"insertion":insertion}))
  }.await;
        if !keep || result.is_err() {
            let _ = tokio::fs::remove_file(path).await;
        }
        result
    }
    async fn require_session(&self, id: &str) -> Result<(), String> {
        if self.active_session(id).await {
            Ok(())
        } else {
            Err("Dictation cancelled".into())
        }
    }
}
