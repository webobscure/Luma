use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    sync::LazyLock,
};
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum Layout {
    En,
    Ru,
}
impl Layout {
    pub fn other(self) -> Self {
        if self == Self::En {
            Self::Ru
        } else {
            Self::En
        }
    }
    pub fn name(self) -> &'static str {
        if self == Self::En {
            "en"
        } else {
            "ru"
        }
    }
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stroke {
    pub keycode: u16,
    pub shift_key: bool,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct Correction {
    pub original: String,
    pub replacement: String,
}
#[derive(Deserialize)]
struct Trigrams {
    floor: f64,
    trigrams: HashMap<String, f64>,
}
#[derive(Deserialize)]
struct Corpus {
    english: HashSet<String>,
    russian: HashSet<String>,
    ignored: Vec<String>,
    keys: HashMap<u16, [String; 4]>,
    trigrams: HashMap<Layout, Trigrams>,
}
static CORPUS: LazyLock<Corpus> =
    LazyLock::new(|| serde_json::from_str(include_str!("../data/layout.json")).unwrap());
#[derive(Clone)]
pub struct LayoutEngine {
    keys: HashMap<u16, [String; 4]>,
}
impl Default for LayoutEngine {
    fn default() -> Self {
        Self {
            keys: CORPUS.keys.clone(),
        }
    }
}
impl LayoutEngine {
    pub fn install_map(&mut self, value: &serde_json::Value) -> bool {
        let mut keys = HashMap::new();
        if let Some(en) = value["en"].as_object() {
            for (key, chars) in en {
                let Ok(code) = key.parse::<u16>() else {
                    continue;
                };
                let ru = &value["ru"][key];
                if let (Some(a), Some(b), Some(c), Some(d)) = (
                    chars[0].as_str(),
                    chars[1].as_str(),
                    ru[0].as_str(),
                    ru[1].as_str(),
                ) {
                    if !a.is_empty() && !c.is_empty() {
                        keys.insert(code, [a.into(), b.into(), c.into(), d.into()]);
                    }
                }
            }
        }
        if keys.len() < 20 {
            return false;
        }
        self.keys = keys;
        true
    }
    pub fn is_letter(&self, key: u16) -> bool {
        self.keys.contains_key(&key)
    }
    pub fn word(&self, strokes: &[Stroke], layout: Layout) -> String {
        let offset = if layout == Layout::En { 0 } else { 2 };
        strokes
            .iter()
            .filter_map(|s| {
                self.keys
                    .get(&s.keycode)
                    .map(|p| p[offset + usize::from(s.shift_key)].as_str())
            })
            .collect()
    }
    pub fn correction(
        &self,
        strokes: &[Stroke],
        layout: Layout,
        allow_single: bool,
        ignored: &[String],
        previous: Option<Layout>,
    ) -> Option<Correction> {
        if self.ignored(&self.word(strokes, layout), ignored) {
            return None;
        }
        let mut punctuation = None;
        if layout == Layout::En
            && strokes.len() > 1
            && [39, 40, 41, 26, 27, 51, 52].contains(&strokes.last()?.keycode)
        {
            if let Some(mut prefix) = self.direct(
                &strokes[..strokes.len() - 1],
                layout,
                allow_single,
                previous,
            ) {
                let known = CORPUS.russian.contains(&prefix.replacement.to_lowercase());
                let mark = self.word(&strokes[strokes.len() - 1..], layout);
                prefix.original.push_str(&mark);
                prefix.replacement.push_str(&mark);
                if known {
                    return Some(prefix);
                }
                punctuation = Some(prefix);
            }
        }
        self.direct(strokes, layout, allow_single, previous)
            .or(punctuation)
    }
    pub fn ignored(&self, word: &str, custom: &[String]) -> bool {
        let token = word
            .trim_end_matches(['.', ',', ';', ':', '!', '?'])
            .to_lowercase();
        CORPUS
            .ignored
            .iter()
            .chain(custom)
            .any(|s| s.to_lowercase() == token)
    }
    fn direct(
        &self,
        strokes: &[Stroke],
        layout: Layout,
        allow_single: bool,
        previous: Option<Layout>,
    ) -> Option<Correction> {
        if strokes.is_empty() || strokes.len() > 40 || (strokes.len() == 1 && !allow_single) {
            return None;
        }
        let other = layout.other();
        let original = self.word(strokes, layout);
        let replacement = self.word(strokes, other);
        let original_known = dictionary(layout).contains(&original.to_lowercase());
        let replacement_known = dictionary(other).contains(&replacement.to_lowercase());
        let advantage = if strokes.len() >= 8 {
            3.0
        } else if strokes.len() >= 5 {
            4.0
        } else {
            6.0
        } + if previous == Some(other) {
            -1.0
        } else if previous == Some(layout) {
            1.0
        } else {
            0.0
        };
        if original_known
            || (!replacement_known
                && score(&replacement, other) < score(&original, layout) + advantage)
        {
            return None;
        }
        Some(Correction {
            original,
            replacement,
        })
    }
    pub fn convert(&self, text: &str) -> Option<(Layout, String)> {
        let latin = text.chars().filter(char::is_ascii_alphabetic).count();
        let ru = text
            .chars()
            .filter(|c| matches!(c,'а'..='я'|'А'..='Я'|'ё'|'Ё'))
            .count();
        if latin == 0 && ru == 0 {
            return None;
        }
        let source = if latin >= ru { Layout::En } else { Layout::Ru };
        let offset = if source == Layout::En { 0 } else { 2 };
        let mut output = String::new();
        for c in text.chars() {
            let s = c.to_string();
            let found = self.keys.values().find_map(|p| {
                if p[offset] == s {
                    Some(&p[2 - offset])
                } else if p[offset + 1] == s {
                    Some(&p[3 - offset])
                } else {
                    None
                }
            });
            output.push_str(found.map(String::as_str).unwrap_or(&s));
        }
        if output == text {
            None
        } else {
            Some((source.other(), output))
        }
    }
    pub fn physical_plan(&self, text: &str) -> Option<Vec<(u16, bool, Option<Layout>)>> {
        let mut plan = Vec::new();
        for c in text.chars() {
            let independent = match c {
                ' ' => Some(57),
                '\n' => Some(28),
                '\t' => Some(15),
                _ => None,
            };
            if let Some(key) = independent {
                plan.push((key, false, None));
                continue;
            }
            let s = c.to_string();
            let mut found = None;
            for layout in [Layout::En, Layout::Ru] {
                let offset = if layout == Layout::En { 0 } else { 2 };
                for (key, p) in &self.keys {
                    if p[offset] == s {
                        found = Some((*key, false, Some(layout)));
                        break;
                    }
                    if p[offset + 1] == s {
                        found = Some((*key, true, Some(layout)));
                        break;
                    }
                }
                if found.is_some() {
                    break;
                }
            }
            if found.is_none() {
                for (plain, shift, key) in [
                    ('1', '!', 2),
                    ('2', '@', 3),
                    ('3', '#', 4),
                    ('4', '$', 5),
                    ('5', '%', 6),
                    ('6', '^', 7),
                    ('7', '&', 8),
                    ('8', '*', 9),
                    ('9', '(', 10),
                    ('0', ')', 11),
                    ('-', '_', 12),
                    ('=', '+', 13),
                    ('/', '?', 53),
                ] {
                    if c == plain || c == shift {
                        found = Some((key, c == shift, Some(Layout::En)));
                        break;
                    }
                }
            }
            plan.push(found?);
        }
        Some(plan)
    }
}
fn dictionary(layout: Layout) -> &'static HashSet<String> {
    if layout == Layout::En {
        &CORPUS.english
    } else {
        &CORPUS.russian
    }
}
fn score(word: &str, layout: Layout) -> f64 {
    let lower = word.to_lowercase();
    let table = &CORPUS.trigrams[&layout];
    let padded: Vec<char> = format!(" {lower} ").chars().collect();
    let plausibility = if padded.len() < 3 {
        table.floor
    } else {
        padded
            .windows(3)
            .map(|p| {
                table
                    .trigrams
                    .get(&p.iter().collect::<String>())
                    .copied()
                    .unwrap_or(table.floor)
            })
            .sum::<f64>()
            / (padded.len() - 2) as f64
    };
    let vowels = if layout == Layout::En {
        "aeiouy"
    } else {
        "аеёиоуыэюя"
    };
    (if dictionary(layout).contains(&lower) {
        12.0
    } else {
        0.0
    }) + ((plausibility + 12.0) * 1.5).clamp(-6.0, 10.0)
        + if lower.chars().any(|c| vowels.contains(c)) {
            1.0
        } else if lower.chars().count() >= 4 {
            -2.0
        } else {
            0.0
        }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[derive(Deserialize)]
    struct Case {
        strokes: Vec<Stroke>,
        layout: Layout,
        expected: Option<Correction>,
    }
    #[test]
    fn matches_existing_typescript_detector_on_shared_corpus() {
        let engine = LayoutEngine::default();
        let cases: Vec<Case> =
            serde_json::from_str(include_str!("../data/layout-parity.json")).unwrap();
        for case in cases {
            assert_eq!(
                engine.correction(&case.strokes, case.layout, true, &[], None),
                case.expected,
                "{}",
                engine.word(&case.strokes, case.layout)
            );
        }
    }
    #[test]
    fn preserves_acronyms_and_custom_exceptions() {
        let engine = LayoutEngine::default();
        assert!(engine.ignored("API.", &[]));
        assert!(engine.ignored("бД", &[]));
        assert!(engine.ignored("WMS", &["wms".into()]));
    }
}
