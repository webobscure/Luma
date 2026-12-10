use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplicationContext {
    pub application_name: Option<String>,
    pub application_id: Option<String>,
    pub process_id: Option<i32>,
    pub bundle_path: Option<String>,
    pub executable_path: Option<String>,
    pub is_secure_field: Option<bool>,
}

pub fn is_game(context: &ApplicationContext) -> bool {
    let id = context
        .application_id
        .as_deref()
        .unwrap_or("")
        .to_lowercase();
    for prefix in ["com.notproton.launcher.", "com.notproton.game."] {
        if let Some(suffix) = id.strip_prefix(prefix) {
            if !suffix.is_empty() && suffix.bytes().all(|c| c.is_ascii_digit()) {
                return true;
            }
        }
    }
    [&context.bundle_path, &context.executable_path]
        .into_iter()
        .flatten()
        .any(|path| {
            let path = format!(
                "/{}",
                path.replace('\\', "/")
                    .to_lowercase()
                    .trim_start_matches('/')
            );
            path.contains("/notproton/launchers/")
                || path.contains("/notproton/runners/")
                || path
                    .split_once("/steamapps/common/")
                    .is_some_and(|(_, rest)| !rest.trim_matches('/').is_empty())
        })
}

pub fn permits_layout_change(context: &ApplicationContext, expected_pid: Option<i32>) -> bool {
    let Some(pid) = context.process_id.filter(|p| *p > 0) else {
        return false;
    };
    context.is_secure_field == Some(false)
        && !is_game(context)
        && expected_pid.is_none_or(|expected| expected == pid)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn blocks_both_notproton_wrappers_and_steam_paths() {
        for id in ["com.notproton.launcher.123", "COM.NOTPROTON.GAME.2124490"] {
            let context = ApplicationContext {
                application_id: Some(id.into()),
                process_id: Some(12),
                is_secure_field: Some(false),
                ..Default::default()
            };
            assert!(is_game(&context));
            assert!(!permits_layout_change(&context, None));
        }
        for path in [
            "/games/Steam/steamapps/common/Example/game.exe",
            "C:\\Steam\\steamapps\\common\\Game\\game.exe",
            "/Users/a/NotProton/Runners/wine",
        ] {
            assert!(is_game(&ApplicationContext {
                executable_path: Some(path.into()),
                ..Default::default()
            }));
        }
    }
    #[test]
    fn fails_closed_for_unknown_secure_or_changed_focus() {
        assert!(!permits_layout_change(&ApplicationContext::default(), None));
        let mut context = ApplicationContext {
            process_id: Some(12),
            is_secure_field: Some(false),
            ..Default::default()
        };
        assert!(permits_layout_change(&context, Some(12)));
        assert!(!permits_layout_change(&context, Some(13)));
        context.is_secure_field = Some(true);
        assert!(!permits_layout_change(&context, Some(12)));
        context.is_secure_field = None;
        assert!(!permits_layout_change(&context, Some(12)));
    }
    #[test]
    fn does_not_block_editor_with_game_word_in_name() {
        let context = ApplicationContext {
            application_id: Some("com.notproton.game.editor".into()),
            executable_path: Some("/Applications/Steam Editor.app/Contents/MacOS/editor".into()),
            process_id: Some(8),
            is_secure_field: Some(false),
            ..Default::default()
        };
        assert!(permits_layout_change(&context, None));
    }
}
