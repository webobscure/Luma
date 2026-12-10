//! Explicitly isolated integration harness. Exercises the packaged host and
//! the real overlay IPC without microphone access or production profile data.
use crate::Backend;
use serde_json::{json, Value};
use std::{
    sync::Arc,
    time::{Duration, Instant},
};
use tauri::Manager;
async fn wait(backend: &Backend, state: &str) -> Result<Value, String> {
    let deadline = Instant::now() + Duration::from_secs(12);
    loop {
        let status = backend.native_status();
        if status["state"] == state {
            return Ok(status);
        }
        if status["state"] == "error" {
            return Err(status.to_string());
        }
        if Instant::now() > deadline {
            return Err(format!("Expected {state}, got {status}"));
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}
#[tauri::command]
pub async fn smoke_native_scenario(
    backend: tauri::State<'_, Arc<Backend>>,
    app: tauri::AppHandle,
) -> Result<Value, String> {
    if !backend.fixture_mode() {
        return Err("Native lifecycle harness is disabled".into());
    }
    backend.store()?.update_preferences(&json!({"historyEnabled":true,"insertionMode":"internal-editor","transformationPresetId":"none","onboardingCompleted":true}))?;
    backend.configure_shortcuts()?;
    app.get_webview_window("main")
        .ok_or("Missing main window")?
        .hide()
        .map_err(|e| e.to_string())?;
    let overlay = app.get_webview_window("overlay").ok_or("Missing overlay")?;
    // Wait for the shared overlay bridge to register before clicking its buttons.
    tokio::time::sleep(Duration::from_millis(400)).await;
    let start = backend.inner().start_native(&app).await?;
    let first = start["sessionId"].as_str().ok_or("No capture session")?;
    backend.cancel_native(&app, Some(first)).await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    if backend.native_status()["state"] != "idle" {
        return Err("Cancelled startup overwrote idle".into());
    }
    let pending = backend.inner().start_native(&app).await?;
    let cancelled = pending["sessionId"]
        .as_str()
        .ok_or("No pending session")?
        .to_string();
    backend.inner().stop_native(&app).await?;
    wait(&backend, "transcribing").await?;
    let deadline = Instant::now() + Duration::from_secs(4);
    while backend
        .fixture_sequence
        .load(std::sync::atomic::Ordering::Acquire)
        < 1
    {
        if Instant::now() > deadline {
            return Err("ASR did not receive recording".into());
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    overlay
        .eval("document.querySelector('.cancel-action').click()")
        .map_err(|e| e.to_string())?;
    wait(&backend, "idle").await?;
    backend.inner().start_native(&app).await?;
    wait(&backend, "recording").await?;
    overlay
        .eval("document.querySelector('.complete-action').click()")
        .map_err(|e| e.to_string())?;
    wait(&backend, "transcribing").await?;
    backend.cancel_native(&app, Some(&cancelled)).await;
    let result = wait(&backend, "idle").await?;
    if result["result"]["transcript"] != "Native dictation 2" {
        return Err(format!("Previous dictation leaked: {result}"));
    }
    tokio::time::sleep(Duration::from_millis(1700)).await;
    let history = backend.store()?.history()?;
    if history.as_array().unwrap().len() != 1 || history[0]["text"] != "Native dictation 2" {
        return Err("Cancelled recognition reached history".into());
    }
    backend.inner().start_native(&app).await?;
    wait(&backend, "recording").await?;
    overlay
        .eval("document.querySelector('.cancel-action').click()")
        .map_err(|e| e.to_string())?;
    wait(&backend, "idle").await?;
    backend.inner().start_native(&app).await?;
    wait(&backend, "recording").await?;
    backend.inner().stop_native(&app).await?;
    backend.inner().stop_native(&app).await?;
    let result = wait(&backend, "idle").await?;
    if result["result"]["transcript"] != "Native dictation 3" {
        return Err("Duplicate finish created another recognition".into());
    }
    let history = backend.store()?.history()?;
    if history.as_array().unwrap().len() != 2 {
        return Err("Duplicate or missing history".into());
    }
    // Key release must finish even after another modifier and a mouse click.
    backend
        .store()?
        .update_preferences(&json!({"activationMode":"hold","holdKey":"right-option"}))?;
    backend.configure_shortcuts()?;
    app.get_webview_window("main")
        .unwrap()
        .hide()
        .map_err(|e| e.to_string())?;
    let (sender, receiver) = tokio::sync::mpsc::unbounded_channel();
    let observer = Arc::clone(backend.inner());
    let observer_app = app.clone();
    let task = tauri::async_runtime::spawn(async move {
        observer.observe_input(observer_app, receiver).await;
    });
    let event = |keycode, down, mouse, alt, meta, revision| crate::macos::InputEvent {
        keycode,
        down,
        mouse,
        alt,
        ctrl: false,
        meta,
        shift: false,
        revision,
        action: None,
    };
    sender
        .send(event(3640, true, false, true, false, 1))
        .map_err(|e| e.to_string())?;
    wait(&backend, "recording").await?;
    sender
        .send(event(3675, true, false, true, true, 2))
        .map_err(|e| e.to_string())?;
    sender
        .send(event(0, false, true, true, true, 3))
        .map_err(|e| e.to_string())?;
    sender
        .send(event(3640, false, false, false, true, 4))
        .map_err(|e| e.to_string())?;
    let released = wait(&backend, "idle").await?;
    drop(sender);
    task.abort();
    if released["result"]["transcript"] != "Native dictation 4" {
        return Err(format!(
            "Held key did not finish after a chord and mouse click: {released}"
        ));
    }
    Ok(
        json!({"ok":true,"nativeCaptureController":true,"cancelDuringStartup":true,"releaseDuringStartup":true,"overlayCompleteButton":true,"overlayCancelRecording":true,"overlayCancelRecognition":true,"latePreviousResultDiscarded":true,"staleCancellationIgnored":true,"duplicateFinishCoalesced":true,"hiddenMainWindow":true,"holdReleaseAfterChordAndMouse":true,"historyEntries":backend.store()?.history()?.as_array().unwrap().len(),"transcript":result["result"]["transcript"]}),
    )
}
