use crate::layout::{Layout, LayoutEngine, Stroke};
#[derive(Default, Clone)]
pub struct WordBuffer {
    pub strokes: Vec<Stroke>,
    pub words: Vec<(Vec<Stroke>, String)>,
    pub dash: bool,
    pub recent: Vec<Stroke>,
}
pub enum Effect {
    Reset,
    Wait(u64),
    None,
}
impl WordBuffer {
    pub fn reset(&mut self) {
        self.strokes.clear();
        self.words.clear();
        self.dash = false;
    }
    pub fn empty(&self) -> bool {
        self.strokes.is_empty() && self.words.is_empty()
    }
    pub fn observe(
        &mut self,
        key: u16,
        shift: bool,
        modified: bool,
        engine: &LayoutEngine,
    ) -> Effect {
        if crate::shortcuts::modifier(key) {
            if !self.strokes.is_empty() && self.words.is_empty() {
                self.recent = self.strokes.clone();
            }
            let dash = self.dash && [42, 54].contains(&key);
            self.reset();
            self.dash = dash;
            return Effect::Reset;
        }
        if modified {
            self.reset();
            self.recent.clear();
            return Effect::Reset;
        }
        if [12, 74].contains(&key) && (!shift || key == 74) {
            self.reset();
            self.dash = true;
            return Effect::Reset;
        }
        if self.dash {
            if !engine.is_letter(key) && key != 14 && !(2..=13).contains(&key) {
                self.reset();
            }
            return Effect::None;
        }
        if engine.is_letter(key) {
            self.strokes.push(Stroke {
                keycode: key,
                shift_key: shift,
            });
            if self.strokes.len() > 40 || self.count() > 120 {
                self.reset();
                return Effect::Reset;
            }
            return Effect::Wait(300);
        }
        if key == 14 {
            if self.strokes.pop().is_none() {
                if let Some((word, _)) = self.words.pop() {
                    self.strokes = word;
                }
            }
            return if self.strokes.is_empty() {
                Effect::Reset
            } else {
                Effect::Wait(300)
            };
        }
        let separator = match key {
            57 => " ",
            28 => "\n",
            15 => "\t",
            _ => "",
        };
        if !separator.is_empty() && !self.strokes.is_empty() {
            self.words
                .push((std::mem::take(&mut self.strokes), separator.into()));
            return Effect::Wait(8);
        }
        self.reset();
        self.recent.clear();
        Effect::Reset
    }
    pub fn count(&self) -> usize {
        self.strokes.len()
            + self
                .words
                .iter()
                .map(|(s, p)| s.len() + p.len())
                .sum::<usize>()
    }
    pub fn correction(
        &self,
        engine: &LayoutEngine,
        layout: Layout,
        ignored: &[String],
    ) -> Option<(usize, String, Layout)> {
        let mut previous = None;
        let mut replacement = String::new();
        let mut last_corrected = false;
        let mut count = 0;
        for (strokes, separator) in self
            .words
            .iter()
            .map(|(s, p)| (s.as_slice(), p.as_str()))
            .chain((!self.strokes.is_empty()).then_some((self.strokes.as_slice(), "")))
        {
            let correction =
                engine.correction(strokes, layout, !separator.is_empty(), ignored, previous);
            last_corrected = correction.is_some();
            previous = Some(if last_corrected {
                layout.other()
            } else {
                layout
            });
            replacement.push_str(
                &correction
                    .map(|c| c.replacement)
                    .unwrap_or_else(|| engine.word(strokes, layout)),
            );
            replacement.push_str(separator);
            count += strokes.len() + separator.len();
        }
        if last_corrected && count > 0 {
            Some((count, replacement, layout.other()))
        } else {
            None
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keeps_dash_flags_across_shift_backspace_and_pauses() {
        let mut b = WordBuffer::default();
        let e = LayoutEngine::default();
        b.observe(12, false, false, &e);
        b.observe(54, true, false, &e);
        b.observe(48, true, false, &e);
        b.observe(14, true, false, &e);
        b.observe(17, true, false, &e);
        assert!(b.dash);
        assert!(b.empty());
        b.observe(57, false, false, &e);
        assert!(!b.dash);
    }
    #[test]
    fn rejects_stale_recent_word_after_navigation() {
        let mut b = WordBuffer::default();
        let e = LayoutEngine::default();
        b.observe(30, false, false, &e);
        b.observe(3640, false, false, &e);
        assert_eq!(b.recent.len(), 1);
        b.observe(57419, false, false, &e);
        assert!(b.recent.is_empty());
    }
    #[test]
    fn complete_words_convert_in_both_directions_and_keep_the_separator() {
        let engine = LayoutEngine::default();
        for (keys, layout, expected, target) in [
            (
                vec![34, 35, 48, 32, 20, 49],
                Layout::En,
                "привет ",
                Layout::Ru,
            ),
            (vec![35, 18, 38, 38, 24], Layout::Ru, "hello ", Layout::En),
        ] {
            let mut buffer = WordBuffer::default();
            for key in &keys {
                buffer.observe(*key, false, false, &engine);
            }
            buffer.observe(57, false, false, &engine);
            assert_eq!(
                buffer.correction(&engine, layout, &[]),
                Some((keys.len() + 1, expected.into(), target))
            );
        }
    }
    #[test]
    fn explicit_abbreviation_exceptions_survive_a_completed_word() {
        let engine = LayoutEngine::default();
        let mut buffer = WordBuffer::default();
        for key in [17, 50, 31] {
            buffer.observe(key, true, false, &engine);
        }
        buffer.observe(57, false, false, &engine);
        assert!(buffer
            .correction(&engine, Layout::En, &["WMS".into()])
            .is_none());
    }
}
