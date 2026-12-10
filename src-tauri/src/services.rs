use crate::{llm, macos, Backend};
use luma_core::{
    game_guard::{permits_layout_change, ApplicationContext},
    layout::Layout,
    text,
};
use serde_json::{json, Value};
use std::{
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};
use tauri::{Emitter, Manager};
impl Backend {
    pub async fn context(&self) -> Result<ApplicationContext, String> {
        serde_json::from_value(
            self.input
                .request(json!({"type":"keyboard-context"}))
                .await?["context"]
                .clone(),
        )
        .map_err(|e| e.to_string())
    }
    pub async fn layout(&self) -> Result<Layout, String> {
        serde_json::from_value(
            self.input.request(json!({"type":"layout"})).await?["layout"].clone(),
        )
        .map_err(|e| e.to_string())
    }
    pub async fn ensure_layout(&self, layout: Layout, pid: i32) -> Result<(), String> {
        self.input
            .request(json!({"type":"ensure-layout","targetLayout":layout,"expectedProcessId":pid}))
            .await?;
        Ok(())
    }
    pub async fn safe_context(&self, expected: Option<i32>) -> Result<ApplicationContext, String> {
        let context = self.context().await?;
        if !permits_layout_change(&context, expected)
            || context.process_id == Some(std::process::id() as i32)
        {
            return Err("Application is protected, unknown or changed".into());
        }
        Ok(context)
    }
    pub fn show_main(&self, app: &tauri::AppHandle, pane: Option<&str>) {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.show();
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
        if let Some(pane) = pane {
            let _ = app.emit("settings:navigate", pane);
        }
    }
    pub fn open_editor(
        &self,
        app: &tauri::AppHandle,
        original: &str,
        text: &str,
        context: &ApplicationContext,
    ) {
        *self.editor_text.lock().unwrap() = text.into();
        *self.editor_target.lock().unwrap() = Some(context.clone());
        let _=app.emit("editor:open-text",json!({"originalText":original,"text":text,"applicationName":context.application_name,"insertionMode":"internal-editor"}));
        self.show_main(app, Some("editor"));
    }
    pub async fn transform(
        &self,
        app: &tauri::AppHandle,
        value: &str,
        preset: &str,
        language: Option<&str>,
        custom: Option<&str>,
    ) -> Result<String, String> {
        if value.chars().count() > 100_000 {
            return Err("Text is too long".into());
        }
        if [
            "none",
            "remove-fillers",
            "remove-repetitions",
            "structured-list",
        ]
        .contains(&preset)
        {
            return text::call("transform",json!({"text":value,"presetId":preset,"context":{"operationId":uuid::Uuid::new_v4().to_string(),"preferredTerms":[],"allowExternalService":false}}))?.as_str().map(String::from).ok_or("Invalid transformed text".into());
        }
        let instruction = if preset == "custom" {
            custom.map(String::from)
        } else {
            text::call("instruction", json!({"presetId":preset}))?
                .as_str()
                .map(String::from)
        }
        .filter(|s| !s.trim().is_empty())
        .ok_or("Unknown preset or empty instruction")?;
        self.prepare_smart(app).await?;
        let prompt = text::call(
            "transformation-prompt",
            json!({"text":value,"instruction":instruction,"targetLanguage":language}),
        )?;
        let response=self.llm.request(json!({"prompt":prompt,"transform":true,"maxTokens":(value.chars().count()*2).clamp(128,2048)})).await?;
        text::call(
            "sanitize-transformation",
            json!({"text":value,"output":response["text"]}),
        )?
        .as_str()
        .map(String::from)
        .ok_or("Invalid transformation".into())
    }
    pub fn smart_status(&self) -> Value {
        self.smart_status.lock().unwrap().clone()
    }
    pub(crate) fn smart_state(
        &self,
        app: &tauri::AppHandle,
        state: &str,
        progress: f64,
        error: Option<&str>,
    ) {
        let mut status = json!({"state":state,"progress":progress,"modelName":"Qwen3.5-0.8B Q8_0","modelSizeBytes":834_000_000});
        if let Some(error) = error {
            status["error"] = json!(error)
        }
        *self.smart_status.lock().unwrap() = status.clone();
        let _ = app.emit("models:smart-correction-status-changed", status);
    }
    pub async fn prepare_smart(&self, app: &tauri::AppHandle) -> Result<Value, String> {
        let _prepare = self.model_prepare.lock().await;
        let result: Result<(), String> = async {
            let path = self
                .data_dir
                .join("models/smart-correction")
                .join(llm::FILE);
            if !path.exists() {
                self.download_smart(app, &path).await?;
            }
            self.smart_state(app, "loading", 1.0, None);
            self.llm.prepare().await?;
            Ok(())
        }
        .await;
        match result {
            Ok(()) => {
                self.smart_state(app, "ready", 1.0, None);
                Ok(self.smart_status())
            }
            Err(error) => {
                self.smart_state(app, "error", 0.0, Some(&error));
                Err(error)
            }
        }
    }
    async fn download_smart(
        &self,
        app: &tauri::AppHandle,
        path: &std::path::Path,
    ) -> Result<(), String> {
        use futures_util::StreamExt;
        use sha2::{Digest, Sha256};
        use tokio::io::AsyncWriteExt;
        self.smart_state(app, "downloading", 0.0, None);
        let client = reqwest::Client::builder()
            .https_only(true)
            .connect_timeout(Duration::from_secs(15))
            .build()
            .map_err(|e| e.to_string())?;
        let metadata: Value = client
            .get("https://huggingface.co/api/models/ggml-org/Qwen3.5-0.8B-GGUF/tree/main")
            .send()
            .await
            .map_err(|e| e.to_string())?
            .error_for_status()
            .map_err(|e| e.to_string())?
            .json()
            .await
            .map_err(|e| e.to_string())?;
        let model = metadata
            .as_array()
            .and_then(|a| a.iter().find(|f| f["path"] == llm::FILE))
            .ok_or("Model metadata is unavailable")?;
        let expected = model["lfs"]["oid"]
            .as_str()
            .ok_or("Model checksum is unavailable")?;
        let size = model["size"]
            .as_u64()
            .filter(|n| *n > 1_000_000 && *n < 2_000_000_000)
            .ok_or("Invalid model size")?;
        tokio::fs::create_dir_all(path.parent().unwrap())
            .await
            .map_err(|e| e.to_string())?;
        let partial = path.with_extension("gguf.partial");
        let result: Result<(), String> = async {
            let response = client
                .get(format!(
                    "https://huggingface.co/ggml-org/Qwen3.5-0.8B-GGUF/resolve/main/{}",
                    llm::FILE
                ))
                .send()
                .await
                .map_err(|e| e.to_string())?
                .error_for_status()
                .map_err(|e| e.to_string())?;
            let mut stream = response.bytes_stream();
            let mut file = tokio::fs::File::create(&partial)
                .await
                .map_err(|e| e.to_string())?;
            let mut total = 0;
            let mut hash = Sha256::new();
            let mut last = Instant::now();
            while let Some(chunk) = tokio::time::timeout(Duration::from_secs(60), stream.next())
                .await
                .map_err(|_| "Model download timed out")?
            {
                let chunk = chunk.map_err(|e| e.to_string())?;
                total += chunk.len() as u64;
                if total > size {
                    return Err("Model exceeds advertised size".into());
                }
                hash.update(&chunk);
                file.write_all(&chunk).await.map_err(|e| e.to_string())?;
                if last.elapsed() > Duration::from_millis(150) {
                    last = Instant::now();
                    self.smart_state(app, "downloading", total as f64 / size as f64, None);
                }
            }
            file.sync_all().await.map_err(|e| e.to_string())?;
            drop(file);
            if total != size || format!("{:x}", hash.finalize()) != expected {
                return Err("Model integrity check failed".into());
            }
            tokio::fs::rename(&partial, path)
                .await
                .map_err(|e| e.to_string())?;
            Ok(())
        }
        .await;
        if result.is_err() {
            let _ = tokio::fs::remove_file(partial).await;
        }
        result
    }
    pub async fn clipboard_write(&self, value: &str) -> Result<(), String> {
        if value.chars().count() > 100_000 {
            return Err("Text is too long".into());
        }
        self.input
            .request(json!({"type":"clipboard-write","text":value}))
            .await?;
        Ok(())
    }
    pub async fn deliver_native(
        &self,
        app: &tauri::AppHandle,
        (original, value): (&str, &str),
        context: &ApplicationContext,
        preferences: &Value,
        integration: &Value,
        alive: &AtomicBool,
    ) -> Result<&'static str, String> {
        let blocked = preferences["blockedApplicationIds"]
            .as_array()
            .is_some_and(|ids| {
                ids.iter().any(|id| {
                    id.as_str()
                        .is_some_and(|id| application_matches(context, id))
                })
            })
            || integration["strategy"]["blockReason"].is_string();
        let mode = if preferences["autoPaste"] == false {
            "clipboard-only"
        } else {
            integration["matchedRuleId"]
                .as_str()
                .and(integration["strategy"]["preferredMode"].as_str())
                .unwrap_or(preferences["insertionMode"].as_str().unwrap_or("keyboard"))
        };
        if !alive.load(Ordering::Acquire) {
            return Err("Insertion cancelled".into());
        }
        if !blocked && mode == "clipboard-only" {
            self.clipboard_write(value).await?;
            return Ok("clipboard");
        }
        if !blocked
            && mode != "internal-editor"
            && self.insert(value, context, mode, alive).await.is_ok()
        {
            return Ok("pasted");
        }
        if !alive.load(Ordering::Acquire) {
            return Err("Insertion cancelled".into());
        }
        self.open_editor(app, original, value, context);
        Ok("skipped")
    }
    pub async fn insert(
        &self,
        value: &str,
        context: &ApplicationContext,
        mode: &str,
        alive: &AtomicBool,
    ) -> Result<(), String> {
        let _edit = self.input_edit.lock().await;
        let pid = context.process_id.ok_or("Unknown target application")?;
        self.safe_context(Some(pid)).await?;
        if !macos::trusted(false) || !alive.load(Ordering::Acquire) {
            return Err("Input is not available".into());
        }
        if mode == "accessibility" && macos::set_selected_text(value) {
            return Ok(());
        }
        if mode == "keyboard" {
            let plan = self.layout_engine.lock().unwrap().physical_plan(value);
            if let Some(plan) = plan.filter(|plan| plan.len() <= 10_000) {
                let mut layout = None;
                let revision = self.input_revision.load(Ordering::Acquire);
                for (key, shift, target) in plan {
                    if !alive.load(Ordering::Acquire)
                        || self.input_revision.load(Ordering::Acquire) != revision
                    {
                        return Err("Insertion interrupted by user input".into());
                    }
                    if let Some(target) = target {
                        if layout != Some(target) {
                            self.ensure_layout(target, pid).await?;
                            self.safe_context(Some(pid)).await?;
                            layout = Some(target);
                        }
                    }
                    macos::post_key(key, shift, false)?;
                }
                return Ok(());
            }
            if macos::set_selected_text(value) {
                return Ok(());
            }
        }
        let snapshot = self
            .input
            .request(json!({"type":"clipboard-snapshot"}))
            .await?;
        if snapshot["clipboardRestorable"] != true {
            return Err("Clipboard contains data that cannot be safely restored".into());
        }
        let written=self.input.request(json!({"type":"clipboard-write","text":value,"expectedChangeCount":snapshot["clipboardChangeCount"]})).await?;
        let result: Result<(), String> = async {
            self.safe_context(Some(pid)).await?;
            if !alive.load(Ordering::Acquire) {
                return Err("Insertion cancelled".into());
            }
            macos::post_key(47, false, true)?;
            tokio::time::sleep(Duration::from_millis(180)).await;
            Ok(())
        }
        .await;
        let restored=self.input.request(json!({"type":"clipboard-restore","expectedChangeCount":written["clipboardChangeCount"],"clipboardItems":snapshot["clipboardItems"]})).await;
        result?;
        restored?;
        Ok(())
    }
    pub async fn execute_voice(
        &self,
        app: &tauri::AppHandle,
        command: &str,
        context: &ApplicationContext,
        alive: &AtomicBool,
    ) -> Result<Option<String>, String> {
        let previous = self.last_transcript.lock().unwrap().clone();
        match command {
            "cancel" => {}
            "open-settings" => self.show_main(app, None),
            "copy-text" => self.clipboard_write(&previous).await?,
            "undo-editor" => {
                let _ = app.emit("editor:command", "undo");
                self.show_main(app, Some("editor"));
            }
            "save-note" => {
                self.store()?.upsert_template(&json!({"id":uuid::Uuid::new_v4().to_string(),"name":"Заметка","text":previous,"pinned":false}))?;
                self.show_main(app, Some("templates"));
            }
            "clear-editor" => {
                use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
                let (dialog_tx, dialog_rx) = tokio::sync::oneshot::channel();
                app.dialog()
                    .message("Очистить текст в редакторе?")
                    .title("Luma")
                    .kind(MessageDialogKind::Warning)
                    .buttons(tauri_plugin_dialog::MessageDialogButtons::OkCancel)
                    .show(move |ok| {
                        let _ = dialog_tx.send(ok);
                    });
                if dialog_rx.await.unwrap_or(false) && alive.load(Ordering::Acquire) {
                    self.open_editor(app, &previous, "", context);
                }
            }
            "insert-text" | "repeat-insertion" => return Ok(Some(previous)),
            "delete-last-word" => {
                let text = previous
                    .trim_end()
                    .rsplit_once(char::is_whitespace)
                    .map(|p| p.0)
                    .unwrap_or("");
                return Ok(Some(text.to_string()));
            }
            "shorten" | "formal" | "translate-en" => {
                let preset = if command == "translate-en" {
                    "translate"
                } else {
                    command
                };
                let text = self
                    .transform(app, &previous, preset, Some("English"), None)
                    .await?;
                if alive.load(Ordering::Acquire) {
                    return Ok(Some(text));
                }
            }
            _ => return Err("Unknown voice command".into()),
        }
        Ok(None)
    }
}
pub fn application_matches(context: &ApplicationContext, rule: &str) -> bool {
    let rule = rule.trim().to_lowercase();
    if rule.is_empty() {
        return false;
    }
    let bundle = context
        .bundle_path
        .as_ref()
        .and_then(|p| std::path::Path::new(p).file_stem())
        .and_then(|p| p.to_str())
        .map(String::from);
    let matches = [
        context.application_id.as_ref(),
        context.application_name.as_ref(),
        context.bundle_path.as_ref(),
        context.executable_path.as_ref(),
        bundle.as_ref(),
    ]
    .into_iter()
    .flatten()
    .any(|s| {
        let value = s.to_lowercase();
        value == rule || (rule.contains('/') && value.starts_with(&rule))
    });
    matches
}
