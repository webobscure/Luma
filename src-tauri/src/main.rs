#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
#[cfg(not(target_os = "macos"))]
compile_error!("Luma Rust Preview currently targets macOS. Use the existing Electron build on other platforms.");
mod capture;
mod input;
mod lifecycle;
mod llm;
mod macos;
mod recording;
mod services;
mod smoke;
use luma_core::{
    audio::pcm32_to_wav,
    helper::HelperClient,
    storage::{bounded_text, now, Store},
};
use serde_json::{json, Value};
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicU64},
        Arc, Mutex, RwLock,
    },
    time::{Duration, Instant},
};
use tauri::{Emitter, Manager};
use tokio::io::AsyncWriteExt;

#[derive(Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct SmokeConfig {
    fixture_path: PathBuf,
    report_path: PathBuf,
    #[serde(default)]
    scenario: Option<String>,
}

const VERSION: &str = env!("CARGO_PKG_VERSION");
const ENGINE: &str = "Parakeet V3 · Core ML";
struct Session {
    id: String,
    started: Instant,
    duration_ms: u64,
    pending: bool,
    result: Option<(String, String)>,
}
struct Backend {
    store: Mutex<Store>,
    data_dir: PathBuf,
    asr: HelperClient,
    asr_status: Mutex<Value>,
    session: tokio::sync::Mutex<Option<Session>>,
    smoke: Option<SmokeConfig>,
    input: HelperClient,
    llm: HelperClient,
    capture: Arc<capture::CapturePort>,
    native_session: tokio::sync::Mutex<Option<recording::NativeSession>>,
    native_status: Mutex<Value>,
    state_revision: AtomicU64,
    input_revision: Arc<AtomicU64>,
    monitor_running: Arc<AtomicBool>,
    monitor_stop: Arc<AtomicBool>,
    hotkey_capture: Arc<AtomicBool>,
    shortcuts: Arc<RwLock<Vec<luma_core::shortcuts::Shortcut>>>,
    preferences: Arc<RwLock<Arc<Value>>>,
    model_prepare: tokio::sync::Mutex<()>,
    input_edit: tokio::sync::Mutex<()>,
    layout_engine: Mutex<luma_core::layout::LayoutEngine>,
    last_transcript: Mutex<String>,
    editor_text: Mutex<String>,
    editor_target: Mutex<Option<luma_core::game_guard::ApplicationContext>>,
    smart_status: Mutex<Value>,
    meter: Arc<Mutex<(f32, Instant)>>,
    quitting: AtomicBool,
    overlay_dragging: AtomicBool,
    fixture_sequence: AtomicU64,
    hold_owner: Arc<Mutex<Option<(u16, String)>>>,
}
impl Backend {
    fn store(&self) -> Result<std::sync::MutexGuard<'_, Store>, String> {
        self.store.lock().map_err(|_| "Storage lock failed".into())
    }
    fn status(&self) -> Value {
        self.asr_status.lock().unwrap().clone()
    }
    fn update_status(&self, app: &tauri::AppHandle, state: &str, error: Option<&str>) {
        let mut status = asr_status(state);
        if let Some(error) = error {
            status["error"] = json!(error);
        }
        *self.asr_status.lock().unwrap() = status.clone();
        let _ = app.emit("models:asr-status-changed", status);
    }
    fn info(&self) -> Result<Value, String> {
        let store = self.store()?;
        Ok(
            json!({"version":VERSION,"platform":"darwin","asrEngine":ENGINE,
            "recordingsDirectory":self.data_dir.join("recordings"),"accelerator":store.preferences()?["accelerator"],
            "preferences":store.preferences()?,"vocabulary":store.vocabulary()?,"history":store.history()?,
            "templates":store.templates()?,"clipboardHistory":store.clipboard_history()?,
            "overlayPlacement":store.setting("overlay-placement")?.unwrap_or(json!({"mode":"bottom-center"})),
            "globalInputAvailable":macos::trusted(false),"permissionSetupRequired":!macos::trusted(false)&&store.preferences()?["onboardingCompleted"]==true,
            "shortcutConflicts":self.shortcut_conflicts(),"asrStatus":self.status(),"smartCorrection":self.smart_status()}),
        )
    }
    fn diagnostics(&self) -> Result<Value, String> {
        let store = self.store()?;
        let preferences = store.preferences()?;
        Ok(
            json!({"generatedAt":now(),"appVersion":VERSION,"electronVersion":"— (Tauri)","nodeVersion":"— (Rust)",
            "platform":"darwin","architecture":std::env::consts::ARCH,"osRelease":"macOS",
            "permissions":{"microphone":macos::microphone_status(),"globalInput":macos::trusted(false),"globalInputBackend":if self.monitor_running.load(std::sync::atomic::Ordering::Acquire){"native"}else{"none"}},
            "shortcuts":{"configured":self.shortcuts.read().unwrap().len(),"conflicts":self.shortcut_conflicts()},"insertion":{"configured":preferences["insertionMode"],"available":if macos::trusted(false){json!(["keyboard","accessibility","clipboard-safe","clipboard-only","internal-editor"])}else{json!(["clipboard-only","internal-editor"])}},
            "recognition":{"provider":ENGINE,"state":self.status()["state"]},"activeIntegrationId":"generic",
            "protectedStorageAvailable":false,"storage":{"historyEnabled":preferences["historyEnabled"],"historyEntries":store.history()?.as_array().unwrap().len(),"clipboardHistoryEnabled":preferences["clipboardHistoryEnabled"],"clipboardEntries":store.clipboard_history()?.as_array().unwrap().len(),"templates":store.templates()?.as_array().unwrap().len()}}),
        )
    }
}
fn asr_status(state: &str) -> Value {
    json!({"state":state,"progress":if state=="ready"{1.0}else{0.0},"engine":ENGINE,"modelName":"Parakeet TDT 0.6B V3","modelSizeBytes":0})
}
fn smart_status() -> Value {
    json!({"state":"not-downloaded","progress":0,"modelName":"Qwen3.5-0.8B Q8_0","modelSizeBytes":834_000_000})
}
fn update_status() -> Value {
    json!({"state":"disabled","currentVersion":VERSION,"reason":"unsigned-or-development-build"})
}
fn unknown_command() -> String {
    "Unknown desktop command".into()
}

#[tauri::command]
async fn desktop(
    command: String,
    payload: Value,
    backend: tauri::State<'_, Arc<Backend>>,
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<Value, String> {
    if window.label() != "main"
        && !matches!(
            command.as_str(),
            "overlay:get-info"
                | "overlay:begin-drag"
                | "overlay:end-drag"
                | "overlay:show-menu"
                | "overlay:recording-action"
        )
    {
        return Err("Command is not available in this window".into());
    }
    match command.as_str() {
        "app:get-info" => backend.info(),
        "settings:export" => backend.transfer_settings(&app, false).await,
        "settings:import" => backend.transfer_settings(&app, true).await,
        "settings:pick-application" => backend.pick_application(&app).await,
        "settings:delete-all-user-data" => {
            backend.cancel_native(&app, None).await;
            tokio::join!(backend.asr.stop(), backend.llm.stop());
            backend.store()?.delete_user_data()?;
            for name in ["recordings", "models"] {
                let path = backend.data_dir.join(name);
                if path.exists() {
                    tokio::fs::remove_dir_all(path)
                        .await
                        .map_err(|e| e.to_string())?;
                }
            }
            backend.configure_shortcuts()?;
            Ok(Value::Null)
        }
        "recording:native-status" => Ok(backend.native_status()),
        "recording:native-start" => backend.inner().start_native(&app).await,
        "recording:native-stop" => backend.inner().stop_native(&app).await,
        "recording:native-toggle" => backend.inner().toggle_native(&app).await,
        "recording:native-cancel" => Ok(backend.cancel_native(&app, payload.as_str()).await),
        "audio:request-permission" => Ok(json!(macos::request_microphone().await?)),
        "audio:permission-status" => Ok(json!(macos::microphone_status())),
        "audio:devices" => {
            let port = Arc::clone(&backend.capture);
            tokio::task::spawn_blocking(move || port.devices())
                .await
                .map_err(|e| e.to_string())?
        }
        "overlay:get-info" => Ok(json!({"preferences":backend.store()?.preferences()?})),
        "overlay:recording-action" => match payload.as_str() {
            Some("complete") => backend.inner().stop_native(&app).await,
            Some("cancel") => Ok(backend.cancel_native(&app, None).await),
            _ => Err("Invalid recording action".into()),
        },
        "overlay:begin-drag" => {
            backend
                .overlay_dragging
                .store(true, std::sync::atomic::Ordering::Release);
            if let Some(window) = app.get_webview_window("overlay") {
                window.start_dragging().map_err(|e| e.to_string())?;
            }
            Ok(Value::Null)
        }
        "overlay:end-drag" => {
            backend
                .overlay_dragging
                .store(false, std::sync::atomic::Ordering::Release);
            Ok(Value::Null)
        }
        "overlay:show-menu" => {
            backend.show_main(&app, Some("general"));
            Ok(Value::Null)
        }
        "models:prepare-smart-correction" => backend.prepare_smart(&app).await,
        "settings:list-installed-applications" => Ok(backend
            .input
            .request(json!({"type":"applications"}))
            .await?["applications"]
            .clone()),
        "editor:transform-text" => {
            let started = Instant::now();
            let original = bounded_text(&payload, "text", 100_000)?;
            let transformed = backend
                .transform(
                    &app,
                    original,
                    bounded_text(&payload, "presetId", 100)?,
                    payload["targetLanguage"].as_str(),
                    payload["customInstruction"].as_str(),
                )
                .await?;
            Ok(
                json!({"transformedText":transformed,"changed":transformed!=original,"durationMs":started.elapsed().as_millis()as u64}),
            )
        }
        "recording:set-state" => {
            let state = payload["state"].as_str().ok_or("Invalid recording state")?;
            if !["idle", "starting", "recording", "transcribing", "error"].contains(&state) {
                return Err("Invalid recording state".into());
            }
            app.emit("overlay:state", state)
                .map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "recording:set-audio-level" => {
            let level = payload
                .as_f64()
                .filter(|n| n.is_finite() && (0.0..=1.0).contains(n))
                .ok_or("Invalid audio level")?;
            app.emit("overlay:audio-level", level)
                .map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "recording:begin" => {
            let id = payload.as_str().ok_or("Missing dictation session")?;
            uuid::Uuid::parse_str(id).map_err(|_| "Invalid dictation session")?;
            let mut session = backend.session.lock().await;
            if session.as_ref().is_some_and(|s| s.pending) {
                return Err("Dictation is already active".into());
            }
            *session = Some(Session {
                id: id.into(),
                started: Instant::now(),
                duration_ms: 0,
                pending: false,
                result: None,
            });
            Ok(Value::Null)
        }
        "recording:cancel" => {
            *backend.session.lock().await = None;
            Ok(Value::Null)
        }
        "recording:deliver" => deliver(&backend, &app, payload).await,
        "settings:update-preferences" => {
            luma_core::text::call("validate-preferences", payload.clone())?;
            let previous = backend.store()?.preferences()?;
            if payload.get("launchAtLogin").is_some() {
                use tauri_plugin_autostart::ManagerExt;
                let manager = app.autolaunch();
                if payload["launchAtLogin"] == true {
                    manager.enable()
                } else {
                    manager.disable()
                }
                .map_err(|e| e.to_string())?;
            }
            let preferences = match backend.store()?.update_preferences(&payload) {
                Ok(preferences) => preferences,
                Err(error) => {
                    if payload.get("launchAtLogin").is_some() {
                        use tauri_plugin_autostart::ManagerExt;
                        let manager = app.autolaunch();
                        let _ = if previous["launchAtLogin"] == true {
                            manager.enable()
                        } else {
                            manager.disable()
                        };
                    }
                    return Err(error);
                }
            };
            backend.configure_shortcuts()?;
            app.emit("overlay:preferences-changed", &preferences)
                .map_err(|e| e.to_string())?;
            backend.refresh_overlay(
                &app,
                backend.native_status()["state"].as_str().unwrap_or("idle"),
            );
            if preferences["smartCorrectionEnabled"] == false
                && previous["smartCorrectionEnabled"] == true
            {
                backend.llm.stop().await;
            }
            if preferences["smartCorrectionEnabled"] == true
                && previous["smartCorrectionEnabled"] != true
            {
                let worker = Arc::clone(backend.inner());
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let _ = worker.prepare_smart(&app).await;
                });
            }
            Ok(preferences)
        }
        "onboarding:complete" => {
            let preferences = backend
                .store()?
                .update_preferences(&json!({"onboardingCompleted":true}))?;
            backend.configure_shortcuts()?;
            if payload == true {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.hide();
                }
            }
            Ok(preferences)
        }
        "settings:add-vocabulary-term" | "settings:remove-vocabulary-term" => {
            backend.store()?.change_vocabulary(
                payload.as_str().ok_or("Invalid vocabulary term")?,
                command == "settings:add-vocabulary-term",
            )
        }
        "settings:remove-history-entry" => backend
            .store()?
            .remove_history(payload.as_str().ok_or("Invalid history ID")?),
        "settings:clear-history" => {
            backend.store()?.clear_history()?;
            Ok(Value::Null)
        }
        "templates:upsert" => {
            let templates = backend.store()?.upsert_template(&payload)?;
            backend.configure_shortcuts()?;
            Ok(templates)
        }
        "templates:remove" => {
            let templates = backend
                .store()?
                .remove_template(payload.as_str().ok_or("Invalid template ID")?)?;
            backend.configure_shortcuts()?;
            Ok(templates)
        }
        "clipboard-history:clear" => {
            backend.store()?.clear_clipboard()?;
            Ok(Value::Null)
        }
        "overlay:set-placement" => {
            if ![
                json!("bottom-left"),
                json!("bottom-center"),
                json!("bottom-right"),
            ]
            .contains(&payload)
            {
                return Err("Invalid placement".into());
            }
            let placement = json!({"mode":payload});
            backend
                .store()?
                .set_setting("overlay-placement", &placement)?;
            backend.place_overlay(&app)?;
            app.emit("overlay:placement-changed", &placement)
                .map_err(|e| e.to_string())?;
            Ok(placement)
        }
        "settings:copy-text" => {
            copy_text(payload.as_str().ok_or("Invalid text")?).await?;
            Ok(Value::Null)
        }
        "diagnostics:get-report" => backend.diagnostics(),
        "diagnostics:copy-report" => {
            copy_text(&serde_json::to_string_pretty(&backend.diagnostics()?).unwrap()).await?;
            Ok(Value::Null)
        }
        "models:prepare-asr" => {
            backend.update_status(&app, "loading", None);
            match backend.asr.prepare().await {
                Ok(()) => {
                    backend.update_status(&app, "ready", None);
                    Ok(backend.status())
                }
                Err(error) => {
                    backend.update_status(&app, "error", Some(&error));
                    Err(error)
                }
            }
        }
        "updates:get-status" | "updates:check" => Ok(update_status()),
        "updates:install" => Ok(json!(false)),
        "permissions:request-global-input" => Ok(json!(macos::trusted(payload["prompt"] == true))),
        "settings:set-hotkey-capture" => {
            let active = payload.as_bool().ok_or("Invalid capture flag")?;
            backend
                .hotkey_capture
                .store(active, std::sync::atomic::Ordering::Release);
            Ok(json!(active))
        }
        "permissions:open-system-settings" => {
            let url = match payload.as_str() {
                Some("microphone") => {
                    "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"
                }
                Some("accessibility") => {
                    "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
                }
                _ => return Err("Unknown permission".into()),
            };
            let status = tokio::process::Command::new("/usr/bin/open")
                .arg(url)
                .status()
                .await
                .map_err(|e| e.to_string())?;
            if !status.success() {
                return Err("Could not open System Settings".into());
            }
            Ok(Value::Null)
        }
        "editor:insert-text" => {
            let text = payload
                .as_str()
                .filter(|s| s.chars().count() <= 100_000)
                .ok_or("Invalid text")?;
            let target = backend.editor_target.lock().unwrap().clone();
            let outcome = if let Some(context) = target {
                if let Some(pid) = context.process_id {
                    backend
                        .input
                        .request(json!({"type":"activate","expectedProcessId":pid}))
                        .await?;
                    tokio::time::sleep(Duration::from_millis(100)).await;
                }
                backend
                    .insert(text, &context, "keyboard", &AtomicBool::new(true))
                    .await?;
                "inserted"
            } else {
                backend.clipboard_write(text).await?;
                "copied"
            };
            Ok(
                json!({"operationId":uuid::Uuid::new_v4().to_string(),"providerId":"native","outcome":outcome,"usedFallback":outcome!="inserted","attempts":[]}),
            )
        }
        "updates:open-releases-page" => {
            tokio::process::Command::new("/usr/bin/open")
                .arg("https://github.com/webobscure/curekey/releases")
                .status()
                .await
                .map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        _ => Err(unknown_command()),
    }
}

#[tauri::command]
async fn finish_recording(
    request: tauri::ipc::Request<'_>,
    backend: tauri::State<'_, Arc<Backend>>,
    app: tauri::AppHandle,
) -> Result<Value, String> {
    let id = request
        .headers()
        .get("x-session-id")
        .and_then(|v| v.to_str().ok())
        .ok_or("Missing session ID")?
        .to_string();
    let sample_rate = request
        .headers()
        .get("x-sample-rate")
        .and_then(|v| v.to_str().ok());
    if sample_rate != Some("16000") {
        return Err("Expected 16 kHz PCM".into());
    }
    let duration = request
        .headers()
        .get("x-duration-ms")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<u64>().ok())
        .filter(|n| *n <= 900_000)
        .ok_or("Invalid recording duration")?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected binary audio".into());
    };
    if bytes.len() < 4800 * 4 {
        return Err("Recording is too short".into());
    }
    let started = Instant::now();
    let keep_recordings = backend.store()?.preferences()?["keepRecordings"] == true;
    let wav = pcm32_to_wav(bytes)?;
    {
        let mut session = backend.session.lock().await;
        let active = session
            .as_mut()
            .filter(|s| s.id == id && !s.pending)
            .ok_or("Stale or repeated dictation session")?;
        active.started = started;
        active.duration_ms = duration;
        active.pending = true;
    }
    let directory = backend.data_dir.join("recordings");
    let path = directory.join(format!("{}.wav", uuid::Uuid::new_v4()));
    let result: Result<Value,String> = async {
        tokio::fs::create_dir_all(&directory).await.map_err(|e|e.to_string())?;
        tokio::fs::write(&path, wav).await.map_err(|e|e.to_string())?;
        backend.update_status(&app,"loading",None);
        let response = backend.asr.request(json!({"type":"transcribe","audioPath":path})).await?;
        backend.update_status(&app,"ready",None);
        let text = response["text"].as_str().ok_or("Missing transcript")?.to_string();
        let vocabulary = backend.store()?.vocabulary()?;
        let mut session = backend.session.lock().await;
        let active = session.as_mut().filter(|s|s.id==id).ok_or("Dictation was cancelled")?;
        let recording_path = if keep_recordings { path.to_string_lossy().to_string() } else { String::new() };
        active.result=Some((text.clone(),recording_path.clone()));
        Ok(json!({"text":text,"recordingPath":recording_path,"latencyMs":started.elapsed().as_millis() as u64,"vocabulary":vocabulary}))
    }.await;
    if !keep_recordings || result.is_err() {
        let _ = tokio::fs::remove_file(&path).await;
    }
    if let Err(ref error) = result {
        backend.update_status(&app, "error", Some(error));
        let mut session = backend.session.lock().await;
        if session.as_ref().is_some_and(|s| s.id == id) {
            *session = None;
        }
    }
    result
}

async fn deliver(
    backend: &Backend,
    app: &tauri::AppHandle,
    payload: Value,
) -> Result<Value, String> {
    let id = bounded_text(&payload, "sessionId", 100)?;
    let transcript = payload["transcript"]
        .as_str()
        .filter(|s| s.len() <= 100_000)
        .ok_or("Invalid transcript")?;
    let mut session = backend.session.lock().await;
    let active = session
        .as_ref()
        .filter(|s| s.id == id && s.result.is_some())
        .ok_or("Stale dictation delivery")?;
    let (original, path) = active.result.as_ref().unwrap();
    let latency = active.started.elapsed().as_millis() as u64;
    // Preview deliberately delivers to its own editor. Global insertion and
    // layout correction cannot interfere with the production Electron process.
    let result = json!({"recordingPath":path,"transcript":transcript,"engine":ENGINE,"latencyMs":latency,"insertion":"skipped"});
    if !transcript.is_empty() {
        app.emit(
            "editor:open-text",
            json!({"originalText":original,"text":transcript,"insertionMode":"internal-editor"}),
        )
        .map_err(|e| e.to_string())?;
        backend
            .store()?
            .add_history(transcript, active.duration_ms, latency, "skipped")?;
    }
    *session = None;
    Ok(result)
}
async fn copy_text(text: &str) -> Result<(), String> {
    if text.chars().count() > 100_000 {
        return Err("Text is too long".into());
    }
    let mut child = tokio::process::Command::new("/usr/bin/pbcopy")
        .kill_on_drop(true)
        .stdin(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    {
        let mut stdin = child.stdin.take().ok_or("Clipboard input unavailable")?;
        stdin
            .write_all(text.as_bytes())
            .await
            .map_err(|e| e.to_string())?;
    }
    let status = tokio::time::timeout(Duration::from_secs(3), child.wait())
        .await
        .map_err(|_| "Clipboard timed out")?
        .map_err(|e| e.to_string())?;
    if status.success() {
        Ok(())
    } else {
        Err("Clipboard operation failed".into())
    }
}
#[tauri::command]
async fn smoke_fixture(
    backend: tauri::State<'_, Arc<Backend>>,
) -> Result<tauri::ipc::Response, String> {
    let config = backend.smoke.as_ref().ok_or("Smoke harness is disabled")?;
    let bytes = tokio::fs::read(&config.fixture_path)
        .await
        .map_err(|e| e.to_string())?;
    Ok(tauri::ipc::Response::new(bytes))
}
#[tauri::command]
async fn smoke_report(
    result: Value,
    backend: tauri::State<'_, Arc<Backend>>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    let config = backend.smoke.as_ref().ok_or("Smoke harness is disabled")?;
    tokio::fs::write(
        &config.report_path,
        serde_json::to_vec_pretty(&result).unwrap(),
    )
    .await
    .map_err(|e| e.to_string())?;
    backend.asr.stop().await;
    app.exit(if result["ok"] == true { 0 } else { 1 });
    Ok(())
}
fn main() {
    if std::env::args().nth(1).as_deref() == Some("--luma-audio-check") {
        if macos::microphone_status() != "granted" {
            println!(
                "{}",
                json!({"ok":false,"permission":macos::microphone_status()})
            );
            return;
        }
        let port = capture::CapturePort::new(None, |_| {});
        let id = uuid::Uuid::new_v4().to_string();
        let result = port
            .start(id.clone(), String::new(), Arc::new(AtomicBool::new(true)))
            .and_then(|_| {
                std::thread::sleep(Duration::from_millis(300));
                port.stop(id)
            });
        println!(
            "{}",
            match result {
                Ok(bytes) =>
                    json!({"ok":!bytes.is_empty(),"nativeFrames16k":bytes.len()/4,"durationMs":bytes.len()/64}),
                Err(error) => json!({"ok":false,"error":error}),
            }
        );
        return;
    }
    if std::env::args().nth(1).as_deref() == Some("--luma-permissions") {
        println!(
            "{}",
            json!({"accessibility":macos::trusted(false),"microphone":macos::microphone_status()})
        );
        return;
    }

    if std::env::args().nth(1).as_deref() == Some("--luma-test-asr") {
        if std::env::var_os("LUMA_PREVIEW_SMOKE_CONFIG").is_none()
            || std::env::var_os("LUMA_PREVIEW_DATA_DIR").is_none()
        {
            std::process::exit(2)
        }
        use std::io::{BufRead, Write};
        println!("CVJSON:{{\"event\":\"ready\"}}");
        let _ = std::io::stdout().flush();
        for line in std::io::stdin().lock().lines() {
            let request: Value =
                serde_json::from_str(&line.expect("Fixture input")).expect("Fixture request");
            let sequence = request["fixtureSequence"].as_u64().unwrap_or(0);
            std::thread::sleep(Duration::from_millis(if sequence == 1 { 1500 } else { 25 }));
            println!(
                "CVJSON:{}",
                json!({"id":request["id"],"text":format!("Native dictation {sequence}")})
            );
            let _ = std::io::stdout().flush();
        }
        return;
    }
    if std::env::args().nth(1).as_deref() == Some("--luma-llm-worker") {
        let path = std::env::args_os().nth(2).expect("Model path");
        if let Err(error) = llm::worker(std::path::Path::new(&path)) {
            eprintln!("Local model failed: {error}");
            std::process::exit(1)
        }
        return;
    }
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_autostart::Builder::new()
                .app_name("Luma")
                .arg("--from-autostart")
                .build(),
        );
    let builder = if std::env::var_os("LUMA_PREVIEW_SMOKE_CONFIG").is_some()
        && std::env::var_os("LUMA_PREVIEW_DATA_DIR").is_some()
    {
        builder
    } else {
        builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(backend) = app.try_state::<Arc<Backend>>() {
                backend.show_main(app, None);
            }
        }))
    };
    builder.setup(|app| {
            // Release keeps the established identifier and profile. Explicit
            // fixture runs must always choose an isolated data directory.
            let smoke = std::env::var_os("LUMA_PREVIEW_SMOKE_CONFIG")
                .map(|path| -> Result<SmokeConfig, Box<dyn std::error::Error>> {
                    Ok(serde_json::from_slice(&std::fs::read(path)?)?)
                })
                .transpose()?;
            if smoke.is_some() && std::env::var_os("LUMA_PREVIEW_DATA_DIR").is_none() {
                return Err("Smoke harness requires an isolated data directory".into());
            }
            let data_dir = std::env::var_os("LUMA_PREVIEW_DATA_DIR")
                .map(PathBuf::from)
                .unwrap_or(app.path().data_dir()?.join("cure-voicer"));
            if smoke.is_none()&&macos::legacy_running(){return Err("Сначала завершите прежнюю Luma через меню в строке меню, затем откройте новую версию.".into())}
            std::fs::create_dir_all(&data_dir)?;
            let database=data_dir.join("cure-voicer.sqlite3");
            let migration=data_dir.join(".luma-rust-profile-v1");
            if smoke.is_none()&&!migration.exists()&&database.exists(){
                let directory=data_dir.join("backups");std::fs::create_dir_all(&directory)?;
                Store::snapshot(&database,&directory.join(format!("before-rust-{}.sqlite3",now().replace(':',"-"))))?;
            }

            let helper_dir = if cfg!(debug_assertions) {
                PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("binaries")
            } else {
                app.path().resource_dir()?.join("bin")
            };
            let meter=Arc::new(Mutex::new((0.0,Instant::now())));
            let level_meter=Arc::clone(&meter);let level_app=app.handle().clone();
            let fixture=if smoke.as_ref().and_then(|s|s.scenario.as_deref())==Some("native-lifecycle"){Some(std::fs::read(&smoke.as_ref().unwrap().fixture_path)?)}else{None};
            let capture=Arc::new(capture::CapturePort::new(fixture,move|level|{*level_meter.lock().unwrap()=(level,Instant::now());let _=level_app.emit("overlay:audio-level",level);}));
            let executable=std::env::current_exe()?;
            let model_path=data_dir.join("models/smart-correction").join(llm::FILE);
            let backend = Arc::new(Backend {
                input: HelperClient::new(helper_dir.join("cure-voicer-input"),&["serve"],"CVINPUT:",Duration::from_secs(3)),
                llm: HelperClient::new(executable,&["--luma-llm-worker",model_path.to_str().ok_or("Invalid model path")?],"LUMALLM:",Duration::from_secs(120)),
                capture,
                native_session: tokio::sync::Mutex::new(None),native_status:Mutex::new(json!({"state":"idle","revision":0})),state_revision:AtomicU64::new(0),
                input_revision:Arc::new(AtomicU64::new(0)),monitor_running:Arc::new(AtomicBool::new(false)),monitor_stop:Arc::new(AtomicBool::new(false)),hotkey_capture:Arc::new(AtomicBool::new(false)),shortcuts:Arc::new(RwLock::new(Vec::new())),preferences:Arc::new(RwLock::new(Arc::new(json!({})))),
                model_prepare:tokio::sync::Mutex::new(()),input_edit:tokio::sync::Mutex::new(()),layout_engine:Mutex::new(luma_core::layout::LayoutEngine::default()),
                last_transcript:Mutex::new(String::new()),editor_text:Mutex::new(String::new()),editor_target:Mutex::new(None),smart_status:Mutex::new(smart_status()),meter,quitting:AtomicBool::new(false),overlay_dragging:AtomicBool::new(false),fixture_sequence:AtomicU64::new(0),hold_owner:Arc::new(Mutex::new(None)),

                store: Mutex::new(Store::open(&data_dir.join("cure-voicer.sqlite3"))?),
                data_dir,
                asr: HelperClient::new(
                    if smoke.as_ref().and_then(|s|s.scenario.as_deref())==Some("native-lifecycle"){std::env::current_exe()?}else{helper_dir.join("cure-voicer-asr")},
                    if smoke.as_ref().and_then(|s|s.scenario.as_deref())==Some("native-lifecycle"){&["--luma-test-asr"]}else{&[]},
                    "CVJSON:",
                    Duration::from_secs(120),
                ),
                asr_status: Mutex::new(asr_status("downloaded")),
                session: tokio::sync::Mutex::new(None),
                smoke,
            });
            if backend.smoke.is_none()&&!migration.exists(){
                let microphone=backend.store()?.preferences()?["microphoneId"].as_str().unwrap_or("").to_string();
                if !microphone.is_empty()&&!backend.capture.devices()?.as_array().unwrap().iter().any(|device|device["id"]==microphone){backend.store()?.update_preferences(&json!({"microphoneId":""}))?;}
                std::fs::write(&migration,b"1\n")?;
            }
            if backend.smoke.as_ref().and_then(|s|s.scenario.as_deref())==Some("native-lifecycle") {
                backend.store()?.update_preferences(&json!({"onboardingCompleted":true}))?;
            }
            backend.configure_shortcuts()?;
            app.manage(Arc::clone(&backend));
            backend.create_surface(app.handle())?;
            backend.start_input(app.handle());
            Ok(())
        })
        .on_window_event(|window,event|{
            let Some(backend)=window.app_handle().try_state::<Arc<Backend>>()else{return};
            match event{
                tauri::WindowEvent::CloseRequested{api,..} if window.label()=="main"=>{api.prevent_close();let _=window.hide();},
                tauri::WindowEvent::Moved(position) if window.label()=="overlay"&&backend.overlay_dragging.load(std::sync::atomic::Ordering::Acquire)=>{
                    let scale=window.scale_factor().unwrap_or(1.0);let placement=json!({"mode":"custom","x":position.x as f64/scale,"y":position.y as f64/scale});if let Ok(store)=backend.store(){let _=store.set_setting("overlay-placement",&placement);}let _=window.app_handle().emit("overlay:placement-changed",placement);
                },_=>{}
            }
        })
        .on_page_load(|webview, event| {
            if event.event() == tauri::webview::PageLoadEvent::Finished
                && webview.label()=="main"
                && webview.app_handle().state::<Arc<Backend>>().smoke.is_some()
            {
                let scenario=webview.app_handle().state::<Arc<Backend>>().smoke.as_ref().and_then(|s|s.scenario.as_deref()).map(String::from);
                let _ = webview.eval(if scenario.as_deref()==Some("native-lifecycle"){include_str!("smoke-native.js")}else{include_str!("smoke.js")});
            }
        })
        .invoke_handler(tauri::generate_handler![
            desktop,
            finish_recording,
            smoke_fixture,
            smoke_report,
            smoke::smoke_native_scenario
        ])
        .build(tauri::generate_context!())
        .expect("Build Luma")
        .run(|app,event|{match event{
            tauri::RunEvent::Reopen{..}=>{if let Some(backend)=app.try_state::<Arc<Backend>>(){backend.show_main(app,None);}},
            tauri::RunEvent::ExitRequested{api,code,..} if code.is_none()=>{api.prevent_exit();if let Some(backend)=app.try_state::<Arc<Backend>>(){backend.quit(app);}},_=>{}
        }});
}
