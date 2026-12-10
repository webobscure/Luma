use chrono::{SecondsFormat, Utc};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde_json::{json, Value};
use std::{path::Path, time::Duration};

pub type Result<T> = std::result::Result<T, String>;
pub fn now() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}
pub fn default_preferences() -> Value {
    serde_json::from_str(include_str!("../default-preferences.json")).unwrap()
}
pub struct Store {
    connection: Connection,
}
impl Store {
    pub fn open(path: &Path) -> Result<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(err)?;
        }
        let connection = Connection::open(path).map_err(err)?;
        connection
            .busy_timeout(Duration::from_secs(3))
            .map_err(err)?;
        connection.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
            CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS dictation_history(id TEXT PRIMARY KEY,created_at TEXT NOT NULL,text TEXT NOT NULL,duration_ms INTEGER NOT NULL,latency_ms INTEGER NOT NULL,insertion TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS templates(id TEXT PRIMARY KEY,name TEXT NOT NULL,text TEXT NOT NULL,pinned INTEGER NOT NULL DEFAULT 0,shortcut TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS clipboard_history(id TEXT PRIMARY KEY,text TEXT NOT NULL,created_at TEXT NOT NULL,application_id TEXT);
            INSERT OR IGNORE INTO schema_migrations(version,applied_at) VALUES(1,datetime('now'));"
        ).map_err(err)?;
        let has_shortcut = connection
            .prepare("PRAGMA table_info(templates)")
            .map_err(err)?
            .query_map([], |row| row.get::<_, String>(1))
            .map_err(err)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(err)?
            .iter()
            .any(|name| name == "shortcut");
        if !has_shortcut {
            connection
                .execute_batch("ALTER TABLE templates ADD COLUMN shortcut TEXT")
                .map_err(err)?;
        }
        Ok(Self { connection })
    }
    /// SQLite online backup includes committed WAL pages. Never copy a live
    /// database with fs::copy or open the production database for writing.
    pub fn snapshot(source: &Path, destination: &Path) -> Result<()> {
        if destination.exists() {
            return Err("Snapshot destination already exists".into());
        }
        let source =
            Connection::open_with_flags(source, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(err)?;
        let mut destination = Connection::open(destination).map_err(err)?;
        let backup = rusqlite::backup::Backup::new(&source, &mut destination).map_err(err)?;
        backup
            .run_to_completion(128, Duration::from_millis(10), None)
            .map_err(err)
    }
    pub fn setting(&self, key: &str) -> Result<Option<Value>> {
        let text: Option<String> = self
            .connection
            .query_row("SELECT value FROM settings WHERE key=?", [key], |r| {
                r.get(0)
            })
            .optional()
            .map_err(err)?;
        text.map(|s| serde_json::from_str(&s).map_err(err))
            .transpose()
    }
    pub fn set_setting(&self, key: &str, value: &Value) -> Result<()> {
        self.connection.execute("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", params![key, value.to_string()]).map_err(err)?;
        Ok(())
    }
    pub fn preferences(&self) -> Result<Value> {
        let mut defaults = default_preferences();
        let stored = self.setting("preferences")?;
        let version = stored
            .as_ref()
            .map(|value| value["shortcutDefaultsVersion"].as_u64().unwrap_or(1))
            .unwrap_or(3);
        if let Some(Value::Object(stored)) = stored {
            defaults.as_object_mut().unwrap().extend(stored);
        }
        let mut bindings = default_preferences()["shortcutBindings"]
            .as_object()
            .unwrap()
            .clone();
        if let Some(existing) = defaults["shortcutBindings"].as_object() {
            bindings.extend(existing.clone());
        }
        if version < 2 && bindings["dictation.preset"] == "CommandOrControl+Shift+P" {
            bindings.insert("dictation.preset".into(), json!(""));
        }
        if version < 3 && bindings["selection.transform"] == "CommandOrControl+Shift+R" {
            bindings.insert("selection.transform".into(), json!(""));
        }
        defaults["shortcutDefaultsVersion"] = json!(3);
        defaults["shortcutBindings"] = json!(bindings);
        Ok(defaults)
    }
    pub fn update_preferences(&self, patch: &Value) -> Result<Value> {
        validate_patch(patch)?;
        crate::text::call("validate-preferences", patch.clone())?;
        let mut preferences = self.preferences()?;
        preferences
            .as_object_mut()
            .unwrap()
            .extend(patch.as_object().unwrap().clone());
        self.set_setting("preferences", &preferences)?;
        Ok(preferences)
    }
    pub fn vocabulary(&self) -> Result<Vec<String>> {
        serde_json::from_value(self.setting("vocabulary")?.unwrap_or(json!([]))).map_err(err)
    }
    pub fn change_vocabulary(&self, term: &str, add: bool) -> Result<Value> {
        let term = term.trim();
        if term.is_empty() || term.chars().count() > 200 {
            return Err("Invalid vocabulary term".into());
        }
        let mut terms = self.vocabulary()?;
        if add {
            if terms.len() >= 1000 {
                return Err("Vocabulary limit reached".into());
            }
            if !terms
                .iter()
                .any(|s| s.to_lowercase() == term.to_lowercase())
            {
                terms.push(term.into());
            }
        } else {
            terms.retain(|s| s != term);
        }
        let value = json!(terms);
        self.set_setting("vocabulary", &value)?;
        Ok(value)
    }
    pub fn history(&self) -> Result<Value> {
        let mut statement = self.connection.prepare("SELECT id,created_at,text,duration_ms,latency_ms,insertion FROM dictation_history ORDER BY created_at DESC LIMIT 100").map_err(err)?;
        let values = statement.query_map([], |r| Ok(json!({"id":r.get::<_,String>(0)?,"createdAt":r.get::<_,String>(1)?,"text":r.get::<_,String>(2)?,"durationMs":r.get::<_,i64>(3)?,"latencyMs":r.get::<_,i64>(4)?,"insertion":r.get::<_,String>(5)?}))).map_err(err)?.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?;
        Ok(json!(values))
    }
    pub fn add_history(
        &self,
        text: &str,
        duration: u64,
        latency: u64,
        insertion: &str,
    ) -> Result<()> {
        if self.preferences()?["historyEnabled"] != true {
            return Ok(());
        }
        let duration = i64::try_from(duration).map_err(err)?;
        let latency = i64::try_from(latency).map_err(err)?;
        self.connection
            .execute(
                "INSERT INTO dictation_history VALUES(?,?,?,?,?,?)",
                params![
                    uuid::Uuid::new_v4().to_string(),
                    now(),
                    text,
                    duration,
                    latency,
                    insertion
                ],
            )
            .map_err(err)?;
        self.connection.execute("DELETE FROM dictation_history WHERE id NOT IN(SELECT id FROM dictation_history ORDER BY created_at DESC LIMIT 100)", []).map_err(err)?;
        Ok(())
    }
    pub fn remove_history(&self, id: &str) -> Result<Value> {
        self.connection
            .execute("DELETE FROM dictation_history WHERE id=?", [id])
            .map_err(err)?;
        self.history()
    }
    pub fn clear_history(&self) -> Result<()> {
        self.connection
            .execute("DELETE FROM dictation_history", [])
            .map_err(err)?;
        Ok(())
    }
    pub fn templates(&self) -> Result<Value> {
        let mut statement = self.connection.prepare("SELECT id,name,text,pinned,shortcut,created_at,updated_at FROM templates ORDER BY pinned DESC,updated_at DESC").map_err(err)?;
        let values = statement.query_map([], |r| Ok(json!({"id":r.get::<_,String>(0)?,"name":r.get::<_,String>(1)?,"text":r.get::<_,String>(2)?,"pinned":r.get::<_,i32>(3)?==1,"shortcut":r.get::<_,Option<String>>(4)?,"createdAt":r.get::<_,String>(5)?,"updatedAt":r.get::<_,String>(6)?}))).map_err(err)?.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?;
        Ok(json!(values))
    }
    pub fn upsert_template(&self, value: &Value) -> Result<Value> {
        let id = bounded_text(value, "id", 100)?;
        let name = bounded_text(value, "name", 100)?;
        let text = bounded_text(value, "text", 100_000)?;
        let pinned = value["pinned"]
            .as_bool()
            .ok_or("Invalid template pinned flag")?;
        let shortcut = value["shortcut"].as_str().filter(|s| !s.is_empty());
        if shortcut.is_some_and(|s| s.len() > 100) {
            return Err("Invalid template shortcut".into());
        }
        let date = now();
        self.connection.execute("INSERT INTO templates(id,name,text,pinned,shortcut,created_at,updated_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,text=excluded.text,pinned=excluded.pinned,shortcut=excluded.shortcut,updated_at=excluded.updated_at", params![id,name,text,pinned,shortcut,date,date]).map_err(err)?;
        self.templates()
    }
    pub fn remove_template(&self, id: &str) -> Result<Value> {
        self.connection
            .execute("DELETE FROM templates WHERE id=?", [id])
            .map_err(err)?;
        self.templates()
    }
    pub fn clipboard_history(&self) -> Result<Value> {
        let days = self.preferences()?["clipboardRetentionDays"]
            .as_i64()
            .unwrap_or(7);
        let cutoff = (Utc::now() - chrono::Duration::days(days))
            .to_rfc3339_opts(SecondsFormat::Millis, true);
        self.connection
            .execute("DELETE FROM clipboard_history WHERE created_at<?", [cutoff])
            .map_err(err)?;
        let mut statement = self.connection.prepare("SELECT id,text,created_at,application_id FROM clipboard_history ORDER BY created_at DESC LIMIT 100").map_err(err)?;
        let values = statement.query_map([], |r| Ok(json!({"id":r.get::<_,String>(0)?,"text":r.get::<_,String>(1)?,"createdAt":r.get::<_,String>(2)?,"applicationId":r.get::<_,Option<String>>(3)?}))).map_err(err)?.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?;
        Ok(json!(values))
    }
    pub fn add_clipboard(&self, text: &str, application: Option<&str>) -> Result<()> {
        if self.preferences()?["clipboardHistoryEnabled"] != true {
            return Ok(());
        }
        self.connection
            .execute("DELETE FROM clipboard_history WHERE text=?", [text])
            .map_err(err)?;
        self.connection
            .execute(
                "INSERT INTO clipboard_history VALUES(?,?,?,?)",
                params![uuid::Uuid::new_v4().to_string(), text, now(), application],
            )
            .map_err(err)?;
        self.connection.execute("DELETE FROM clipboard_history WHERE id NOT IN(SELECT id FROM clipboard_history ORDER BY created_at DESC LIMIT 100)",[]).map_err(err)?;
        Ok(())
    }
    pub fn export_settings(&self) -> Result<Value> {
        Ok(
            json!({"version":1,"exportedAt":now(),"preferences":self.preferences()?,"vocabulary":self.vocabulary()?,"templates":self.templates()?,"overlayPlacement":self.setting("overlay-placement")?.unwrap_or(json!({"mode":"bottom-center"}))}),
        )
    }
    pub fn import_settings(&self, value: &Value) -> Result<Value> {
        if value["version"] != 1 {
            return Err("Unsupported settings format".into());
        }
        validate_patch(&value["preferences"])?;
        crate::text::call("validate-preferences", value["preferences"].clone())?;
        self.connection
            .execute_batch("BEGIN IMMEDIATE")
            .map_err(err)?;
        let result = (|| {
            let preferences = self.update_preferences(&value["preferences"])?;
            if let Some(terms) = value.get("vocabulary") {
                let terms = terms
                    .as_array()
                    .filter(|a| a.len() <= 1000)
                    .ok_or("Invalid vocabulary")?;
                self.set_setting("vocabulary", &json!([]))?;
                for term in terms {
                    self.change_vocabulary(term.as_str().ok_or("Invalid vocabulary term")?, true)?;
                }
            }
            if let Some(templates) = value.get("templates") {
                let templates = templates
                    .as_array()
                    .filter(|a| a.len() <= 500)
                    .ok_or("Invalid templates")?;
                for template in templates {
                    self.upsert_template(template)?;
                }
            }
            if let Some(placement) = value.get("overlayPlacement") {
                if !["bottom-left", "bottom-center", "bottom-right", "custom"]
                    .contains(&placement["mode"].as_str().unwrap_or(""))
                {
                    return Err("Invalid placement".into());
                }
                self.set_setting("overlay-placement", placement)?;
            }
            Ok(preferences)
        })();
        self.connection
            .execute_batch(if result.is_ok() { "COMMIT" } else { "ROLLBACK" })
            .map_err(err)?;
        result
    }
    pub fn delete_user_data(&self) -> Result<()> {
        self.connection.execute_batch("BEGIN IMMEDIATE; DELETE FROM settings; DELETE FROM templates; DELETE FROM clipboard_history; DELETE FROM dictation_history; COMMIT; PRAGMA wal_checkpoint(TRUNCATE); VACUUM;").map_err(err)
    }
    pub fn clear_clipboard(&self) -> Result<()> {
        self.connection
            .execute("DELETE FROM clipboard_history", [])
            .map_err(err)?;
        Ok(())
    }
}
pub fn bounded_text<'a>(value: &'a Value, field: &str, limit: usize) -> Result<&'a str> {
    value[field]
        .as_str()
        .filter(|s| !s.trim().is_empty() && s.chars().count() <= limit)
        .ok_or_else(|| format!("Invalid {field}"))
}
fn validate_patch(patch: &Value) -> Result<()> {
    if patch.to_string().len() > 256 * 1024 {
        return Err("Settings patch is too large".into());
    }
    let defaults = default_preferences();
    for (key, value) in patch.as_object().ok_or("Expected a settings object")? {
        let base = defaults
            .get(key)
            .ok_or_else(|| format!("Unknown setting: {key}"))?;
        let valid_type = match base {
            Value::Bool(_) => value.is_boolean(),
            Value::String(_) => value.is_string(),
            Value::Number(_) => value.as_u64().is_some(),
            Value::Array(_) => value.is_array(),
            Value::Object(_) => value.is_object(),
            _ => false,
        };
        if !valid_type {
            return Err(format!("Invalid setting type: {key}"));
        }
        let choices: &[&str] = match key.as_str() {
            "productMode" => &["dictation", "dictation-keyboard", "keyboard"],
            "activationMode" => &["toggle", "hold"],
            "insertionMode" => &[
                "keyboard",
                "accessibility",
                "clipboard-safe",
                "clipboard-only",
                "internal-editor",
            ],
            "keyboardCorrectionScope" => &["all-except", "only"],
            "theme" => &["system", "light", "dark"],
            "locale" => &["system", "ru", "en"],
            "overlayMotion" => &["calm", "balanced", "expressive"],
            "holdKey" => &[
                "left-control",
                "right-control",
                "left-option",
                "right-option",
                "left-command",
                "right-command",
                "left-shift",
                "right-shift",
                "f6",
                "f7",
                "f8",
                "f9",
                "f10",
                "f11",
                "f12",
            ],
            _ => &[],
        };
        if !choices.is_empty() && !choices.contains(&value.as_str().unwrap_or("")) {
            return Err(format!("Unknown setting value: {key}"));
        }
        if value.as_str().is_some_and(|s| s.chars().count() > 512) {
            return Err(format!("Setting too long: {key}"));
        }
        if [
            "blockedApplicationIds",
            "keyboardCorrectionApplicationIds",
            "keyboardCorrectionIgnoredWords",
        ]
        .contains(&key.as_str())
        {
            let limit = if key == "keyboardCorrectionIgnoredWords" {
                1000
            } else {
                500
            };
            let terms = value.as_array().unwrap();
            if terms.len() > limit
                || terms.iter().any(|v| {
                    v.as_str()
                        .is_none_or(|s| s.trim().is_empty() || s.chars().count() > 512)
                })
            {
                return Err(format!("Invalid list: {key}"));
            }
        }
        if key == "autoStopSilenceMs" && value.as_u64().unwrap() > 30_000 {
            return Err("Invalid silence duration".into());
        }
        if key == "clipboardRetentionDays" && !(1..=365).contains(&value.as_u64().unwrap()) {
            return Err("Invalid clipboard retention".into());
        }
    }
    Ok(())
}
fn err(error: impl std::fmt::Display) -> String {
    error.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reads_electron_schema_and_preserves_dictionary_when_updating_theme() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("cure-voicer.sqlite3");
        let store = Store::open(&path).unwrap();
        store.set_setting("preferences", &json!({"theme":"dark","keyboardCorrectionIgnoredWords":["API","WMS","БД"],"shortcutDefaultsVersion":2,"shortcutBindings":{"selection.transform":"CommandOrControl+Shift+R"}})).unwrap();
        store.change_vocabulary("React", true).unwrap();
        let updated = store.update_preferences(&json!({"theme":"light"})).unwrap();
        assert_eq!(
            updated["keyboardCorrectionIgnoredWords"],
            json!(["API", "WMS", "БД"])
        );
        assert_eq!(updated["shortcutBindings"]["selection.transform"], "");
        drop(store);
        let store = Store::open(&path).unwrap();
        assert_eq!(store.preferences().unwrap()["theme"], "light");
        assert_eq!(store.vocabulary().unwrap(), ["React"]);
    }
    #[test]
    fn snapshot_includes_uncheckpointed_wal_and_never_changes_source() {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source.db");
        let destination = temp.path().join("preview.db");
        let store = Store::open(&source).unwrap();
        store
            .connection
            .execute_batch("PRAGMA wal_autocheckpoint=0")
            .unwrap();
        store.change_vocabulary("TypeScript", true).unwrap();
        Store::snapshot(&source, &destination).unwrap();
        let preview = Store::open(&destination).unwrap();
        assert_eq!(preview.vocabulary().unwrap(), ["TypeScript"]);
        preview.change_vocabulary("Rust", true).unwrap();
        assert_eq!(store.vocabulary().unwrap(), ["TypeScript"]);
        assert!(Store::snapshot(&source, &destination).is_err());
    }
    #[test]
    fn invalid_patch_is_atomic_and_history_respects_privacy_setting() {
        let temp = tempfile::tempdir().unwrap();
        let store = Store::open(&temp.path().join("db")).unwrap();
        assert!(store
            .update_preferences(&json!({"theme":"light","clipboardRetentionDays":0}))
            .is_err());
        assert_eq!(store.preferences().unwrap()["theme"], "system");
        store.add_history("private", 1000, 100, "skipped").unwrap();
        assert_eq!(store.history().unwrap(), json!([]));
        store
            .update_preferences(&json!({"historyEnabled":true}))
            .unwrap();
        store.add_history("retained", 1000, 100, "skipped").unwrap();
        assert_eq!(store.history().unwrap()[0]["text"], "retained");
    }
    #[test]
    fn legacy_preferences_without_version_release_old_reload_binding() {
        let temp = tempfile::tempdir().unwrap();
        let store = Store::open(&temp.path().join("db")).unwrap();
        store
            .set_setting(
                "preferences",
                &json!({"shortcutBindings":{"selection.transform":"CommandOrControl+Shift+R"}}),
            )
            .unwrap();
        assert_eq!(
            store.preferences().unwrap()["shortcutBindings"]["selection.transform"],
            ""
        );
    }
    #[test]
    fn settings_import_rolls_back_all_changes_when_a_late_template_is_invalid() {
        let temp = tempfile::tempdir().unwrap();
        let store = Store::open(&temp.path().join("db")).unwrap();
        store.change_vocabulary("React", true).unwrap();
        let value = json!({"version":1,"preferences":{"theme":"dark"},"vocabulary":["Rust"],"templates":[{"id":"bad","name":"Broken"}]});
        assert!(store.import_settings(&value).is_err());
        assert_eq!(store.preferences().unwrap()["theme"], "system");
        assert_eq!(store.vocabulary().unwrap(), ["React"]);
        assert!(store
            .update_preferences(&json!({"voiceCommands":{"cancel":{"enabled":"yes","phrases":[]}}}))
            .is_err());
    }
    #[test]
    fn clipboard_history_is_opt_in_deduplicated_and_deleted_with_user_data() {
        let temp = tempfile::tempdir().unwrap();
        let store = Store::open(&temp.path().join("db")).unwrap();
        store.add_clipboard("sample", None).unwrap();
        assert_eq!(store.clipboard_history().unwrap(), json!([]));
        store
            .update_preferences(&json!({"clipboardHistoryEnabled":true}))
            .unwrap();
        store.add_clipboard("sample", Some("test.app")).unwrap();
        store.add_clipboard("sample", Some("test.app")).unwrap();
        assert_eq!(
            store.clipboard_history().unwrap().as_array().unwrap().len(),
            1
        );
        store.delete_user_data().unwrap();
        assert_eq!(store.clipboard_history().unwrap(), json!([]));
        assert_eq!(
            store.preferences().unwrap()["clipboardHistoryEnabled"],
            false
        );
    }
}
