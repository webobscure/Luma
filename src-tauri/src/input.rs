use crate::{macos, services::application_matches, Backend};
use luma_core::{
    game_guard::{is_game, ApplicationContext},
    keyboard::{Effect, WordBuffer},
    layout::Layout,
    shortcuts::{self, Shortcut},
};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    sync::{atomic::Ordering, Arc},
    time::{Duration, Instant},
};
use tokio::sync::mpsc;
impl Backend {
    pub fn shortcut_conflicts(&self) -> Vec<String> {
        let shortcuts = self.shortcuts.read().unwrap();
        let mut conflicts = Vec::new();
        for (index, left) in shortcuts.iter().enumerate() {
            for right in &shortcuts[index + 1..] {
                if left.key == right.key && left.single == right.single && left.mask == right.mask {
                    conflicts.push(format!("{} ↔ {}", left.action, right.action));
                }
            }
        }
        conflicts
    }

    pub fn configure_shortcuts(&self) -> Result<(), String> {
        let preferences = self.store()?.preferences()?;
        let mut shortcuts = Vec::new();
        if preferences["activationMode"] == "toggle" {
            if let Some(value) = preferences["accelerator"]
                .as_str()
                .and_then(|s| shortcuts::parse("dictation.toggle", s))
            {
                shortcuts.push(value)
            }
        }
        if let Some(bindings) = preferences["shortcutBindings"].as_object() {
            for (action, value) in bindings {
                if let Some(shortcut) = value.as_str().and_then(|s| shortcuts::parse(action, s)) {
                    shortcuts.push(shortcut)
                }
            }
        }
        for template in self.store()?.templates()?.as_array().into_iter().flatten() {
            if let Some(shortcut) = template["shortcut"].as_str().and_then(|s| {
                shortcuts::parse(
                    &format!("template:{}", template["id"].as_str().unwrap_or("")),
                    s,
                )
            }) {
                shortcuts.push(shortcut)
            }
        }
        for rule in preferences["integrationRules"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|r| r["enabled"] == true)
        {
            if let Some(shortcut) = rule["shortcut"].as_str().and_then(|s| {
                shortcuts::parse(
                    &format!("integration:{}", rule["id"].as_str().unwrap_or("")),
                    s,
                )
            }) {
                shortcuts.push(shortcut)
            }
        }
        *self.preferences.write().unwrap() = Arc::new(preferences);
        *self.shortcuts.write().unwrap() = shortcuts;
        Ok(())
    }
    pub fn start_input(self: &Arc<Self>, app: &tauri::AppHandle) {
        if self.smoke.is_some() {
            return;
        }
        let (sender, receiver) = mpsc::unbounded_channel();
        macos::start_monitor(
            sender,
            Arc::clone(&self.input_revision),
            Arc::clone(&self.monitor_running),
            Arc::clone(&self.monitor_stop),
            Arc::clone(&self.shortcuts),
            Arc::clone(&self.hotkey_capture),
            {
                let backend = Arc::downgrade(self);
                let app = app.clone();
                let owner = Arc::clone(&self.hold_owner);
                Arc::new(move |key| {
                    let session = owner.try_lock().ok().and_then(|mut slot| {
                        if slot.as_ref().is_some_and(|held| held.0 == key) {
                            slot.take().map(|(_, id)| id)
                        } else {
                            None
                        }
                    });
                    if let (Some(id), Some(backend)) = (session, backend.upgrade()) {
                        let app = app.clone();
                        tauri::async_runtime::spawn(async move {
                            let _ = backend.stop_native_for(&app, Some(&id)).await;
                        });
                    }
                })
            },
        );
        let backend = Arc::clone(self);
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            backend.observe_input(app, receiver).await;
        });
    }
    pub(crate) async fn observe_input(
        self: Arc<Self>,
        app: tauri::AppHandle,
        mut receiver: mpsc::UnboundedReceiver<macos::InputEvent>,
    ) {
        let mut word = WordBuffer::default();
        let mut environment: Option<(ApplicationContext, Layout)> = None;
        let mut recent_environment = None;
        let mut deadline: Option<Instant> = None;
        let mut pressed = HashSet::new();
        let mut consumed = HashSet::new();
        let mut hold: Option<(u16, Instant, bool)> = None;
        let mut modifier_action: Option<String> = None;
        let mut tick = tokio::time::interval(Duration::from_millis(20));
        let mut voice_since: Option<Instant> = None;
        loop {
            tokio::select! {
             _=tick.tick()=>{
                if self.monitor_stop.load(Ordering::Acquire) {
                    break;
                }
                if let Some((key, _, started)) = hold {
                    if !self.fixture_mode() && !macos::physical_key_down(key) {
                        hold = None;
                        pressed.remove(&key);
                        let used = consumed.remove(&key);
                        if started {
                            let _ = self.stop_native(&app).await;
                        } else if !used {
                            let preferences = self.preferences.read().unwrap().clone();
                            let bindings = self.shortcuts.read().unwrap().clone();
                            if let Some(action) = bindings
                                .iter()
                                .find(|s| s.single == Some(key))
                                .map(|s| s.action.clone())
                            {
                                self.dispatch_action(&app, &action, &word, &recent_environment, &preferences);
                            }
                        }
                    }
                }
                let preferences = self.preferences.read().unwrap().clone();
                if let Some((key, since, false)) = hold {
                    if since.elapsed() >= Duration::from_millis(220) && !consumed.contains(&key) {
                        if self.fixture_mode() || self.safe_context(None).await.is_ok() {
                            if let Ok(status) = self.start_native(&app).await {
                                if let Some(id) = status["sessionId"].as_str() {
                                    *self.hold_owner.lock().unwrap() = Some((key, id.to_string()));
                                }
                                hold = Some((key, since, true));
                            }
                        } else {
                            hold = None;
                        }
                    }
                }
                let silence = preferences["autoStopSilenceMs"].as_u64().unwrap_or(0);
                let recording = {
                    self.native_session
                        .lock()
                        .await
                        .as_ref()
                        .map(|s| (s.phase, s.started))
                };
                if let Some(("recording", started)) = recording {
                    let (level, _) = *self.meter.lock().unwrap();
                    if level > 0.08 {
                        voice_since = Some(Instant::now())
                    }
                    let stop = started.elapsed() >= Duration::from_secs(900)
                        || (silence > 0
                            && voice_since
                                .is_some_and(|last| last.elapsed() >= Duration::from_millis(silence)));
                    if stop {
                        let _ = self.stop_native(&app).await;
                        voice_since = None;
                    }
                } else {
                    voice_since = None;
                }
                if deadline.is_some_and(|deadline| Instant::now() >= deadline) {
                    deadline = None;
                    if let Some((context, layout)) = environment.as_ref() {
                        let revision = self.input_revision.load(Ordering::Acquire);
                        let ignored: Vec<String> =
                            serde_json::from_value(preferences["keyboardCorrectionIgnoredWords"].clone())
                                .unwrap_or_default();
                        let correction = self.layout_engine.lock().unwrap().clone();
                        if let Some((count, replacement, target)) =
                            word.correction(&correction, *layout, &ignored)
                        {
                            let _ = self
                                .correct_word(context, count, &replacement, target, revision, &preferences)
                                .await;
                            word.reset();
                            environment = None;
                        } else if word.strokes.is_empty() {
                            word.reset();
                            environment = None;
                        }
                    }
                }
            },
             event=receiver.recv()=>{
                let Some(event) = event else { break };
                let _event_revision = event.revision;
                let preferences = self.preferences.read().unwrap().clone();
                // Key release always wins over a consumed modifier gesture.
                if !event.down && hold.is_some_and(|h| h.0 == event.keycode) {
                    let (_, _, started) = hold.take().unwrap();
                    if started {
                        let _ = self.stop_native(&app).await;
                    } else if !consumed.contains(&event.keycode) {
                        let bindings = self.shortcuts.read().unwrap().clone();
                        if let Some(action) = bindings
                            .iter()
                            .find(|s| s.single == Some(event.keycode))
                            .map(|s| s.action.clone())
                        {
                            self.dispatch_action(&app, &action, &word, &recent_environment, &preferences);
                        }
                    }
                }
                if self.hotkey_capture.load(Ordering::Acquire) {
                    pressed.clear();
                    consumed.clear();
                    hold = None;
                    word.reset();
                    deadline = None;
                    continue;
                }
                if event.mouse {
                    word.reset();
                    word.recent.clear();
                    environment = None;
                    recent_environment = None;
                    deadline = None;
                    pressed.clear();
                    consumed.clear();
                    if hold.is_some_and(|h| !h.2) {
                        hold = None;
                    }
                    continue;
                }
                if !event.down {
                    let used = consumed.remove(&event.keycode);
                    pressed.remove(&event.keycode);
                    if shortcuts::modifier(event.keycode) && pressed.is_empty() {
                        if let Some(action) = modifier_action.take() {
                            if !used {
                                self.dispatch_action(&app, &action, &word, &recent_environment, &preferences);
                            }
                        } else if !used
                            && shortcuts::hold_key(preferences["holdKey"].as_str().unwrap_or(""))
                                != Some(event.keycode)
                        {
                            let bindings = self.shortcuts.read().unwrap().clone();
                            if let Some(action) = bindings
                                .iter()
                                .find(|s| s.single == Some(event.keycode))
                                .map(|s| s.action.clone())
                            {
                                self.dispatch_action(&app, &action, &word, &recent_environment, &preferences);
                            }
                        }
                        consumed.clear();
                    }
                    continue;
                }
                if shortcuts::modifier(event.keycode) {
                    if !pressed.insert(event.keycode) {
                        continue;
                    }
                    if pressed.len() > 1 {
                        consumed.extend(pressed.iter().copied());
                        if hold.is_some_and(|h| !h.2) {
                            hold = None;
                        }
                    }
                    if !word.strokes.is_empty() && word.words.is_empty() {
                        recent_environment = environment.clone();
                        word.recent = word.strokes.clone();
                    }
                    let mask = mask(&event);
                    let bindings = self.shortcuts.read().unwrap().clone();
                    modifier_action = bindings
                        .iter()
                        .find(|s| s.key.is_none() && s.single.is_none() && s.mask == mask)
                        .map(|s| s.action.clone());
                    if modifier_action.is_some() {
                        // A complete modifier-only chord is deliberately triggered on release.
                        consumed.clear();
                    }
                } else {
                    consumed.extend(pressed.iter().copied());
                    modifier_action = None;
                    if hold.is_some_and(|h| !h.2) {
                        hold = None;
                    }
                }
                if let Some(action) = event.action.as_deref() {
                    self.dispatch_action(&app, action, &word, &recent_environment, &preferences);
                    word.reset();
                    deadline = None;
                    continue;
                }
                let hold_key = shortcuts::hold_key(preferences["holdKey"].as_str().unwrap_or(""));
                if preferences["activationMode"] == "hold"
                    && preferences["productMode"] != "keyboard"
                    && hold_key == Some(event.keycode)
                    && !consumed.contains(&event.keycode)
                    && pressed.len() <= 1
                {
                    if hold.is_none() {
                        let shared = self
                            .shortcuts
                            .read()
                            .unwrap()
                            .iter()
                            .any(|s| s.single == hold_key);
                        if shared {
                            hold = Some((event.keycode, Instant::now(), false));
                        } else if self.fixture_mode() || self.safe_context(None).await.is_ok() {
                            let status = self.start_native(&app).await;
                            if let Ok(status) = status {
                                if let Some(id) = status["sessionId"].as_str() {
                                    *self.hold_owner.lock().unwrap() = Some((event.keycode, id.to_string()));
                                }
                            }
                            hold = Some((event.keycode, Instant::now(), true));
                        }
                    }
                    word.reset();
                    deadline = None;
                    continue;
                }
                if self.native_session.lock().await.is_some() || preferences["productMode"] == "dictation" {
                    word.reset();
                    deadline = None;
                    continue;
                }
                let was_empty = word.empty();
                let effect = {
                    let engine = self.layout_engine.lock().unwrap();
                    word.observe(
                        event.keycode,
                        event.shift,
                        event.alt || event.ctrl || event.meta,
                        &engine,
                    )
                };
                if was_empty && !word.empty() {
                    let (context, layout) = tokio::join!(self.context(), self.layout());
                    environment = context.ok().zip(layout.ok());
                }
                match effect {
                    Effect::Wait(ms) => deadline = Some(Instant::now() + Duration::from_millis(ms)),
                    Effect::Reset => {
                        deadline = None;
                        if word.empty() {
                            environment = None;
                        }
                    }
                    Effect::None => {}
                }
            }
            }
        }
    }
    async fn correct_word(
        &self,
        context: &ApplicationContext,
        count: usize,
        replacement: &str,
        target: Layout,
        revision: u64,
        preferences: &Value,
    ) -> Result<(), String> {
        let _edit = self.input_edit.lock().await;
        let identifiers = preferences["keyboardCorrectionApplicationIds"].as_array();
        let matches = identifiers.is_some_and(|rules| {
            rules
                .iter()
                .any(|r| r.as_str().is_some_and(|r| application_matches(context, r)))
        });
        if (preferences["keyboardCorrectionScope"] == "only") != matches {
            return Err("Application is excluded".into());
        }
        drop(_edit);
        self.replace_word(context, count, replacement, target, revision, false)
            .await
    }
    async fn replace_word(
        &self,
        context: &ApplicationContext,
        count: usize,
        replacement: &str,
        target: Layout,
        revision: u64,
        manual: bool,
    ) -> Result<(), String> {
        let _edit = self.input_edit.lock().await;
        let pid = context.process_id.ok_or("Unknown application")?;
        let current = self.context().await?;
        if !luma_core::game_guard::permits_layout_change(&current, Some(pid))
            || (!manual && pid == std::process::id() as i32)
        {
            return Err("Application is protected or changed".into());
        }
        if self.input_revision.load(Ordering::Acquire) != revision {
            return Err("Typing continued".into());
        }
        macos::validate_recent_edit(count)?;
        macos::replace_recent_keys(count, replacement, || {
            self.input_revision.load(Ordering::Acquire) == revision
                && macos::fast_application().is_some_and(|app| {
                    luma_core::game_guard::permits_layout_change(&app, Some(pid))
                })
        })?;
        self.ensure_layout(target, pid).await?;
        Ok(())
    }
    fn dispatch_action(
        self: &Arc<Self>,
        app: &tauri::AppHandle,
        action: &str,
        word: &WordBuffer,
        recent: &Option<(ApplicationContext, Layout)>,
        preferences: &Value,
    ) {
        let backend = Arc::clone(self);
        let app = app.clone();
        let action = action.to_string();
        let word = word.clone();
        let recent = recent.clone();
        let preferences = preferences.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(error) = backend
                .input_action(&app, &action, &word, &recent, &preferences)
                .await
            {
                eprintln!("Shortcut action failed: {error}");
            }
        });
    }
    async fn input_action(
        self: &Arc<Self>,
        app: &tauri::AppHandle,
        action: &str,
        word: &WordBuffer,
        recent: &Option<(ApplicationContext, Layout)>,
        preferences: &Value,
    ) -> Result<(), String> {
        let context = self.context().await?;
        if is_game(&context) {
            return Ok(());
        }
        match action {
            "dictation.toggle" | "dictation.preset" => {
                self.toggle_native(app).await?;
            }
            "dictation.cancel" => {
                self.cancel_native(app, None).await;
            }
            "editor.open" => self.show_main(app, Some("editor")),
            "history.open" => self.show_main(app, Some("history")),
            "insertion.repeat" => {
                let text = self.last_transcript.lock().unwrap().clone();
                self.deliver_native(
                    app,
                    (&text, &text),
                    &context,
                    preferences,
                    &Value::Null,
                    &std::sync::atomic::AtomicBool::new(true),
                )
                .await?;
            }
            "selection.transform" => {
                let context = self.safe_context(context.process_id).await?;
                let text = macos::selected_text().ok_or("Select text to transform")?;
                let preset = preferences["transformationPresetId"]
                    .as_str()
                    .unwrap_or("none");
                let transformed = self.transform(app, &text, preset, None, None).await?;
                self.open_editor(app, &text, &transformed, &context);
            }
            "keyboard.switch-layout" => {
                if !luma_core::game_guard::permits_layout_change(&context, context.process_id) {
                    return Err("Application is protected or unknown".into());
                }
                self.input
                    .request(json!({"type":"toggle-layout","expectedProcessId":context.process_id}))
                    .await?;
            }
            "keyboard.correct-selection-or-word" => {
                if !luma_core::game_guard::permits_layout_change(&context, context.process_id) {
                    return Err("Application is protected or unknown".into());
                }
                let selected = macos::selected_text().filter(|s| !s.is_empty());
                if let Some(text) = selected {
                    let converted = self.layout_engine.lock().unwrap().convert(&text);
                    if let Some((layout, replacement)) = converted {
                        let _edit = self.input_edit.lock().await;
                        let current = self.context().await?;
                        if !luma_core::game_guard::permits_layout_change(
                            &current,
                            context.process_id,
                        ) {
                            return Err("Application changed".into());
                        }
                        if macos::selected_text().as_deref() != Some(&text) {
                            return Err("Selection changed".into());
                        }
                        let revision = self.input_revision.load(Ordering::Acquire);
                        macos::replace_selected_keys(&replacement, || {
                            self.input_revision.load(Ordering::Acquire) == revision
                                && macos::fast_application().is_some_and(|app| {
                                    luma_core::game_guard::permits_layout_change(&app, context.process_id)
                                })
                        })?;
                        self.ensure_layout(layout, context.process_id.unwrap())
                            .await?;
                    }
                } else {
                    let strokes = if word.strokes.is_empty() {
                        &word.recent
                    } else {
                        &word.strokes
                    };
                    let layout = if let Some((original, layout)) = recent {
                        if original.process_id != context.process_id {
                            return Err("Application changed".into());
                        }
                        *layout
                    } else {
                        self.layout().await?
                    };
                    if !strokes.is_empty() {
                        let replacement = self
                            .layout_engine
                            .lock()
                            .unwrap()
                            .word(strokes, layout.other());
                        self.replace_word(
                            &context,
                            strokes.len(),
                            &replacement,
                            layout.other(),
                            self.input_revision.load(Ordering::Acquire),
                            true,
                        )
                        .await?;
                    } else {
                        self.input.request(json!({"type":"toggle-layout","expectedProcessId":context.process_id})).await?;
                    }
                }
            }
            action if action.starts_with("template:") => {
                let templates = self.store()?.templates()?;
                if let Some(template) = templates
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|t| t["id"].as_str() == action.strip_prefix("template:"))
                {
                    let value = template["text"].as_str().unwrap_or("");
                    self.deliver_native(
                        app,
                        (value, value),
                        &context,
                        preferences,
                        &Value::Null,
                        &std::sync::atomic::AtomicBool::new(true),
                    )
                    .await?;
                }
            }
            action if action.starts_with("integration:") => {
                let resolution = luma_core::text::call(
                    "integration",
                    json!({"context":context,"rules":preferences["integrationRules"]}),
                )?;
                if resolution["matchedRuleId"].as_str() == action.strip_prefix("integration:") {
                    self.toggle_native(app).await?;
                }
            }
            _ => return Err("Unknown shortcut action".into()),
        }
        Ok(())
    }
}
fn mask(event: &macos::InputEvent) -> u8 {
    u8::from(event.alt)
        | u8::from(event.ctrl) << 1
        | u8::from(event.meta) << 2
        | u8::from(event.shift) << 3
}
pub fn ordinary_action(shortcuts: &[Shortcut], event: &macos::InputEvent) -> Option<String> {
    shortcuts
        .iter()
        .find(|s| s.key == Some(event.keycode) && s.mask == mask(event))
        .map(|s| s.action.clone())
}
