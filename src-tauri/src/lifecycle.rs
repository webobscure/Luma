use crate::Backend;
use luma_core::text;
use serde_json::{json, Value};
use std::{
    sync::{atomic::Ordering, Arc},
    time::Duration,
};
use tauri::{Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
impl Backend {
    pub fn create_surface(
        self: &Arc<Self>,
        app: &tauri::AppHandle,
    ) -> Result<(), Box<dyn std::error::Error>> {
        if self.smoke.is_none() {
            app.set_activation_policy(tauri::ActivationPolicy::Accessory)?;
        }
        let overlay =
            WebviewWindowBuilder::new(app, "overlay", WebviewUrl::App("overlay.html".into()))
                .title("Luma")
                .inner_size(180.0, 66.0)
                .decorations(false)
                .transparent(true)
                .shadow(false)
                .always_on_top(true)
                .skip_taskbar(true)
                .focusable(false)
                .focused(false)
                .accept_first_mouse(true)
                .visible_on_all_workspaces(true)
                .visible(false)
                .build()?;
        overlay.set_ignore_cursor_events(false)?;
        self.place_overlay(app)?;
        if self.smoke.is_some() {
            return Ok(());
        }
        let menu = tauri::menu::MenuBuilder::new(app)
            .text("settings", "Настройки Luma…")
            .text("editor", "Редактор")
            .text("history", "История")
            .separator()
            .text("dictation", "Начать / завершить диктовку")
            .text("cancel", "Отменить диктовку")
            .separator()
            .text("quit", "Завершить Luma")
            .build()?;
        let image =
            tauri::image::Image::new_owned(include_bytes!("../icons/tray.rgba").to_vec(), 18, 18);
        tauri::tray::TrayIconBuilder::with_id("luma")
            .icon_templated(image)
            .tooltip("Luma")
            .menu(&menu)
            .on_menu_event(|app, event| {
                let backend = Arc::clone(app.state::<Arc<Backend>>().inner());
                match event.id().as_ref() {
                    "settings" => backend.show_main(app, None),
                    "editor" => backend.show_main(app, Some("editor")),
                    "history" => backend.show_main(app, Some("history")),
                    "dictation" => {
                        let app = app.clone();
                        tauri::async_runtime::spawn(async move {
                            let _ = backend.toggle_native(&app).await;
                        });
                    }
                    "cancel" => {
                        let app = app.clone();
                        tauri::async_runtime::spawn(async move {
                            backend.cancel_native(&app, None).await;
                        });
                    }
                    "quit" => backend.quit(app),
                    _ => {}
                }
            })
            .build(app)?;
        let preferences = self.store()?.preferences()?;
        self.refresh_overlay(app, "idle");
        if preferences["onboardingCompleted"] == true
            && std::env::args().any(|arg| arg == "--from-autostart")
        {
            if let Some(window) = app.get_webview_window("main") {
                window.hide()?;
            }
        }
        self.background_tasks(app);
        Ok(())
    }
    pub fn place_overlay(&self, app: &tauri::AppHandle) -> Result<(), String> {
        let Some(window) = app.get_webview_window("overlay") else {
            return Ok(());
        };
        let placement = self
            .store()?
            .setting("overlay-placement")?
            .unwrap_or(json!({"mode":"bottom-center"}));
        let monitor = window
            .current_monitor()
            .map_err(|e| e.to_string())?
            .or(app.primary_monitor().map_err(|e| e.to_string())?)
            .ok_or("No display")?;
        let area = monitor.work_area();
        let scale = monitor.scale_factor();
        let width = (180.0 * scale) as i32;
        let height = (66.0 * scale) as i32;
        let x = match placement["mode"].as_str() {
            Some("bottom-left") => area.position.x + 20,
            Some("bottom-right") => area.position.x + area.size.width as i32 - width - 20,
            Some("custom") => placement["x"]
                .as_f64()
                .filter(|n| n.is_finite())
                .map(|n| (n * scale) as i32)
                .unwrap_or(area.position.x),
            _ => area.position.x + (area.size.width as i32 - width) / 2,
        };
        let y = if placement["mode"] == "custom" {
            placement["y"]
                .as_f64()
                .filter(|n| n.is_finite())
                .map(|n| (n * scale) as i32)
                .unwrap_or(area.position.y)
        } else {
            area.position.y + area.size.height as i32 - height - 12
        };
        window
            .set_position(tauri::PhysicalPosition::new(
                x.clamp(
                    area.position.x,
                    area.position.x + area.size.width as i32 - width,
                ),
                y.clamp(
                    area.position.y,
                    area.position.y + area.size.height as i32 - height,
                ),
            ))
            .map_err(|e| e.to_string())
    }
    pub fn quit(self: &Arc<Self>, app: &tauri::AppHandle) {
        if self.quitting.swap(true, Ordering::AcqRel) {
            return;
        }
        self.monitor_stop.store(true, Ordering::Release);
        let backend = Arc::clone(self);
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            backend.cancel_native(&app, None).await;
            let _ = tokio::time::timeout(Duration::from_secs(5), async {
                tokio::join!(backend.asr.stop(), backend.llm.stop(), backend.input.stop());
            })
            .await;
            app.exit(0);
        });
    }
    fn background_tasks(self: &Arc<Self>, app: &tauri::AppHandle) {
        let backend = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_millis(750));
            let mut previous = None;
            loop {
                interval.tick().await;
                if backend.quitting.load(Ordering::Acquire) {
                    break;
                }
                let preferences = backend.preferences.read().unwrap().clone();
                if preferences["clipboardHistoryEnabled"] != true {
                    previous = None;
                    continue;
                }
                let Ok(response) = backend
                    .input
                    .request(json!({"type":"clipboard-text"}))
                    .await
                else {
                    continue;
                };
                let count = response["clipboardChangeCount"].as_i64();
                if count == previous {
                    continue;
                }
                previous = count;
                let Some(value) = response["text"]
                    .as_str()
                    .filter(|s| !s.trim().is_empty() && s.chars().count() <= 10_000)
                else {
                    continue;
                };
                if text::call("sensitive", json!({"text":value})).unwrap_or(json!(true)) == true {
                    continue;
                }
                let context = backend.context().await.unwrap_or_default();
                if context.is_secure_field != Some(false) {
                    continue;
                }
                if let Ok(store) = backend.store() {
                    let _ = store.add_clipboard(value, context.application_id.as_deref());
                }
            }
        });
        let backend = Arc::clone(self);
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            if let Ok(response) = backend.input.request(json!({"type":"keymap"})).await {
                backend
                    .layout_engine
                    .lock()
                    .unwrap()
                    .install_map(&response["keymap"]);
            }
            tokio::time::sleep(Duration::from_millis(900)).await;
            if backend
                .store()
                .and_then(|s| s.preferences())
                .map(|p| p["productMode"] != "keyboard" && p["onboardingCompleted"] == true)
                .unwrap_or(false)
            {
                backend.update_status(&app, "loading", None);
                match backend.asr.prepare().await {
                    Ok(()) => backend.update_status(&app, "ready", None),
                    Err(error) => backend.update_status(&app, "error", Some(&error)),
                }
            }
            if backend
                .store()
                .and_then(|s| s.preferences())
                .map(|p| p["smartCorrectionEnabled"] == true)
                .unwrap_or(false)
            {
                let _ = backend.prepare_smart(&app).await;
            }
        });
    }
    pub async fn transfer_settings(
        &self,
        app: &tauri::AppHandle,
        import: bool,
    ) -> Result<Value, String> {
        use tauri_plugin_dialog::DialogExt;
        let (tx, rx) = tokio::sync::oneshot::channel();
        let dialog = app.dialog().file().add_filter("Настройки Luma", &["json"]);
        if import {
            dialog.pick_file(move |path| {
                let _ = tx.send(path);
            });
        } else {
            dialog
                .set_file_name("luma-settings.json")
                .save_file(move |path| {
                    let _ = tx.send(path);
                });
        }
        let Some(path) = rx.await.map_err(|_| "File dialog closed")? else {
            return Ok(if import { Value::Null } else { json!(false) });
        };
        let path = path.into_path().map_err(|e| e.to_string())?;
        if import {
            let metadata = tokio::fs::metadata(&path)
                .await
                .map_err(|e| e.to_string())?;
            if metadata.len() > 2_000_000 {
                return Err("Settings file is too large".into());
            }
            let value: Value =
                serde_json::from_slice(&tokio::fs::read(path).await.map_err(|e| e.to_string())?)
                    .map_err(|e| e.to_string())?;
            let preferences = self.store()?.import_settings(&value)?;
            self.configure_shortcuts()?;
            self.place_overlay(app)?;
            let _ = app.emit("overlay:preferences-changed", &preferences);
            Ok(preferences)
        } else {
            let data = serde_json::to_vec_pretty(&self.store()?.export_settings()?)
                .map_err(|e| e.to_string())?;
            use std::os::unix::fs::OpenOptionsExt;
            let mut file = std::fs::OpenOptions::new()
                .write(true)
                .create(true)
                .truncate(true)
                .mode(0o600)
                .open(path)
                .map_err(|e| e.to_string())?;
            use std::io::Write;
            file.write_all(&data).map_err(|e| e.to_string())?;
            Ok(json!(true))
        }
    }
    pub async fn pick_application(&self, app: &tauri::AppHandle) -> Result<Value, String> {
        use tauri_plugin_dialog::DialogExt;
        let (tx, rx) = tokio::sync::oneshot::channel();
        app.dialog()
            .file()
            .add_filter("Приложение", &["app"])
            .set_directory("/Applications")
            .pick_file(move |path| {
                let _ = tx.send(path);
            });
        let Some(path) = rx.await.map_err(|_| "File dialog closed")? else {
            return Ok(Value::Null);
        };
        let path = path.into_path().map_err(|e| e.to_string())?;
        if path.extension().and_then(|s| s.to_str()) != Some("app") {
            return Err("Choose an application bundle".into());
        }
        // Read only the selected bundle metadata, never execute a user-chosen path.
        let output = tokio::process::Command::new("/usr/libexec/PlistBuddy")
            .args(["-c", "Print :CFBundleIdentifier"])
            .arg(path.join("Contents/Info.plist"))
            .output()
            .await
            .map_err(|e| e.to_string())?;
        let id = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let name = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("Application");
        Ok(
            json!({"name":name,"ruleId":if output.status.success()&&!id.is_empty(){id}else{path.to_string_lossy().to_string()}}),
        )
    }
}
