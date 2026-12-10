//! Physical accelerator parsing. Unconfigured shortcuts, including hard
//! reload, remain untouched by the event tap.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Shortcut {
    pub action: String,
    pub key: Option<u16>,
    pub single: Option<u16>,
    pub mask: u8,
}
pub fn modifier(key: u16) -> bool {
    [29, 3613, 56, 3640, 3675, 3676, 42, 54].contains(&key)
}
pub fn hold_key(value: &str) -> Option<u16> {
    Some(match value {
        "left-control" => 29,
        "right-control" => 3613,
        "left-option" => 56,
        "right-option" => 3640,
        "left-command" => 3675,
        "right-command" => 3676,
        "left-shift" => 42,
        "right-shift" => 54,
        "f6" => 64,
        "f7" => 65,
        "f8" => 66,
        "f9" => 67,
        "f10" => 68,
        "f11" => 87,
        "f12" => 88,
        _ => return None,
    })
}
pub fn parse(action: &str, value: &str) -> Option<Shortcut> {
    if value.trim().is_empty() {
        return None;
    }
    let mut result = Shortcut {
        action: action.into(),
        key: None,
        single: None,
        mask: 0,
    };
    for token in value.split('+').map(|s| s.trim().to_ascii_lowercase()) {
        let mask = match token.as_str() {
            "commandorcontrol" | "command" | "cmd" | "meta" | "super" => 4,
            "control" | "ctrl" => 2,
            "option" | "alt" => 1,
            "shift" => 8,
            _ => 0,
        };
        if mask != 0 {
            if result.mask & mask != 0 {
                return None;
            }
            result.mask |= mask;
            continue;
        }
        if let Some(key) = match token.as_str() {
            "leftoption" => Some(56),
            "rightoption" => Some(3640),
            "leftcontrol" => Some(29),
            "rightcontrol" => Some(3613),
            "leftcommand" => Some(3675),
            "rightcommand" => Some(3676),
            "leftshift" => Some(42),
            "rightshift" => Some(54),
            _ => None,
        } {
            if value.contains('+') {
                return None;
            }
            result.single = Some(key);
            return Some(result);
        }
        if result.key.is_some() {
            return None;
        }
        result.key = Some(match token.as_str() {
            "space" => 57,
            "backspace" => 14,
            "delete" => 3667,
            "enter" | "return" => 28,
            "escape" | "esc" => 1,
            "tab" => 15,
            "left" => 57419,
            "right" => 57421,
            "up" => 57416,
            "down" => 57424,
            "home" => 3655,
            "end" => 3663,
            "pageup" => 3657,
            "pagedown" => 3665,
            _ => {
                if let Some(number) = token.strip_prefix('f').and_then(|n| n.parse::<u16>().ok()) {
                    match number {
                        1..=10 => 58 + number,
                        11 => 87,
                        12 => 88,
                        _ => return None,
                    }
                } else if token.len() == 1 {
                    let ch = token.as_bytes()[0] as char;
                    let letters = "qwertyuiopasdfghjklzxcvbnm";
                    let keys = [
                        16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 30, 31, 32, 33, 34, 35, 36, 37, 38,
                        44, 45, 46, 47, 48, 49, 50,
                    ];
                    if let Some(index) = letters.find(ch) {
                        keys[index]
                    } else {
                        match ch {
                            '1'..='9' => ch as u16 - '1' as u16 + 2,
                            '0' => 11,
                            '-' => 12,
                            '=' => 13,
                            ',' => 51,
                            '.' => 52,
                            '/' => 53,
                            '[' => 26,
                            ']' => 27,
                            ';' => 39,
                            '\'' => 40,
                            '`' => 41,
                            '\\' => 43,
                            _ => return None,
                        }
                    }
                } else {
                    return None;
                }
            }
        });
    }
    if result.key.is_none() && result.mask.count_ones() < 2 {
        return None;
    }
    Some(result)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ordinary_and_modifier_shortcuts_share_physical_codes() {
        assert_eq!(
            parse("x", "CommandOrControl+Shift+R").unwrap().key,
            Some(19)
        );
        assert_eq!(parse("x", "RightOption").unwrap().single, Some(3640));
        assert_eq!(parse("x", "Ctrl+Option").unwrap().mask, 3);
        assert!(parse("x", "").is_none());
        assert!(parse("x", "Ctrl+Ctrl+R").is_none());
    }
}
