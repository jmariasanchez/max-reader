use serde::Deserialize;
use std::collections::HashSet;

// Fractions of the displayed page, with y measured down to the line center.
#[derive(Deserialize)]
pub(super) struct Line {
    pub text: String,
    pub left: f32,
    pub right: f32,
    pub y: f32,
    pub height: f32,
}

#[derive(Default, Deserialize)]
pub(super) struct Page {
    pub text: String,
    pub fields: String,
    pub lines: Vec<Line>,
}

fn digits(s: &str) -> bool {
    (1..=6).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit())
}

fn page_number(text: &str) -> bool {
    let text = text.trim_matches(['-', '–', '—', ' ']);
    let mut words = text.split_whitespace();
    let Some(first) = words.next() else {
        return false;
    };
    if digits(first) {
        return words.next().is_none();
    }
    first.eq_ignore_ascii_case("page")
        && words.next().is_some_and(digits)
        && match words.next() {
            None => true,
            Some(of) => {
                of.eq_ignore_ascii_case("of")
                    && words.next().is_some_and(digits)
                    && words.next().is_none()
            }
        }
}

impl Line {
    fn margin(&self) -> bool {
        self.y <= 0.10 || self.y >= 0.90
    }

    fn signature(&self) -> Option<String> {
        if !self.margin() || self.text.len() > 512 || page_number(self.text.trim()) {
            return None;
        }
        let text = self
            .text
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .to_lowercase();
        // Folios may alternate between the left and right ends of a running title.
        let key = text.trim_matches(|c: char| c.is_ascii_digit() || " |-–—".contains(c));
        // Don't collapse distinct short headings like 'Chapter 1' and 'Chapter 2'.
        let key = if key.contains(' ') || text.contains('|') {
            key
        } else {
            &text
        };
        (!key.is_empty()).then(|| format!("{}:{key}", if self.y < 0.5 { 't' } else { 'b' }))
    }

    fn side(&self, gutter: f32) -> i8 {
        if self.y < 0.06 || self.y > 0.94 {
            0
        } else if self.right <= gutter - 0.01 {
            -1
        } else if self.left >= gutter + 0.01 {
            1
        } else {
            0
        }
    }
}

// Require two distinct, vertically overlapping stacks, not just an indent,
// a right-aligned folio or a single pair of labels on the same baseline.
fn support(band: &[&Line], gutter: f32) -> usize {
    let mut stacks = [(0, f32::INFINITY, f32::NEG_INFINITY); 2];
    for line in band {
        let side = usize::from(line.left > gutter);
        let (count, top, bottom) = &mut stacks[side];
        if line.y - *bottom > line.height * 0.5 {
            *count += 1;
            *top = top.min(line.y);
            *bottom = line.y;
        }
    }
    let [(l, lt, lb), (r, rt, rb)] = stacks;
    if l >= 2 && r >= 2 && lt.max(rt) < lb.min(rb) {
        l.min(r)
    } else {
        0
    }
}

fn columns(lines: &mut Vec<&Line>) -> bool {
    if lines.len() < 4 {
        return false;
    }
    let mut sorted = lines.clone();
    sorted.sort_by(|a, b| a.y.total_cmp(&b.y).then(a.left.total_cmp(&b.left)));
    let mut best = 0;
    let mut split = 0.5;
    // Search outwards from the center, preferring the central gutter on ties.
    for step in [0, -1, 1, -2, 2, -3, 3, -4, 4] {
        let gutter = 0.5 + step as f32 * 0.025;
        let score = sorted
            .split(|line| line.side(gutter) == 0)
            .map(|band| support(band, gutter))
            .sum();
        if score > best {
            best = score;
            split = gutter;
        }
    }
    if best == 0 {
        return false;
    }
    // Spanning lines (titles, abstracts, captions) separate independent bands.
    for band in sorted.split_mut(|line| line.side(split) == 0) {
        if support(band, split) > 0 {
            band.sort_by_key(|line| line.side(split));
        }
    }
    *lines = sorted;
    true
}

impl Page {
    pub fn signatures(&self) -> HashSet<String> {
        self.lines.iter().filter_map(Line::signature).collect()
    }

    pub fn narration(&self, index: usize, repeated: impl Fn(&str) -> bool) -> String {
        let mut lines: Vec<_> = self
            .lines
            .iter()
            .filter(|line| {
                if !line.margin() {
                    return true;
                }
                if page_number(line.text.trim()) {
                    return false;
                }
                (index == 0 && line.y < 0.5) || !line.signature().is_some_and(|key| repeated(&key))
            })
            .collect();
        let mut text = if columns(&mut lines) || lines.len() != self.lines.len() {
            lines
                .iter()
                .map(|line| line.text.trim())
                .collect::<Vec<_>>()
                .join("\n")
        } else {
            self.text.clone()
        };
        if !self.fields.is_empty() {
            if !text.is_empty() {
                text.push('\n');
            }
            text.push_str(&self.fields);
        }
        text
    }
}
