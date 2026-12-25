// Apply only to the last and first speech fragments of adjacent physical pages.
// In particular, don't search past a blank page for the next readable passage.
pub fn unfinished(left: &str) -> bool {
    let left = left.trim_end();
    let Some(last) = left.chars().next_back() else {
        return false;
    };
    if !last.is_alphanumeric() && !matches!(last, ',' | '-' | '‐' | '‑' | '\u{ad}') {
        return false;
    }
    let mut words = left.split_whitespace();
    if matches!(
        words.next(),
        Some("Chapter" | "Section" | "Part" | "Appendix")
    ) {
        return false;
    }
    // Don't read a short title or an all-caps running head into the body.
    left.chars().any(char::is_lowercase)
        && (left.split_whitespace().count() == 1
            || words.any(|w| w.starts_with(char::is_lowercase)))
}

fn compound(stem: &str, rest: &str) -> bool {
    const STEMS: &[&str] = &[
        "all", "best", "blue", "cost", "cross", "decision", "double", "e", "first", "full", "half",
        "high", "ice", "long", "low", "mid", "multi", "non", "open", "part", "real", "self",
        "short", "single", "so", "time", "twenty", "two", "user", "well", "world",
    ];
    stem.contains(['-', '‐', '‑'])
        || rest.contains(['-', '‐', '‑'])
        || STEMS.contains(&stem.to_ascii_lowercase().as_str())
        || matches!(
            rest.trim_end_matches(|c: char| !c.is_alphabetic()),
            "based" | "free" | "friendly" | "known" | "like" | "proof" | "related" | "wide"
        )
}

/// The source passages stay separate for navigation, bookmarks and highlighting.
pub fn stitch(left: &str, right: &str) -> Option<String> {
    let (left, right) = (left.trim_end(), right.trim_start());
    if !unfinished(left) || !right.starts_with(char::is_lowercase) {
        return None;
    }
    let first = right.split_whitespace().next()?;
    if (matches!(first, "chapter" | "section" | "appendix" | "part")
        && !right.starts_with("part of "))
        || first
            .strip_suffix(['.', ')'])
            .is_some_and(|s| s.len() == 1 || s.chars().all(|c| "ivxlcdm".contains(c)))
    {
        return None;
    }
    if let Some(base) = left.strip_suffix(['-', '‐', '‑', '\u{ad}']) {
        if !base.ends_with(char::is_alphabetic) {
            return None;
        }
        let stem = base.split_whitespace().next_back()?;
        let keep = left.ends_with('‑') || (!left.ends_with('\u{ad}') && compound(stem, first));
        return Some(format!("{}{right}", if keep { left } else { base }));
    }
    Some(format!("{left} {right}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discretionary_and_compound_hyphens() {
        for (left, right, word) in [
            ("inter-", "national", "international"),
            ("contin\u{ad}", "uation", "continuation"),
            ("well-", "known", "well-known"),
            ("sugar-", "free.", "sugar-free."),
            ("state-", "of-the-art", "state-of-the-art"),
            ("mother-in-", "law", "mother-in-law"),
            ("ice‑", "cold", "ice‑cold"),
        ] {
            assert_eq!(stitch(left, right).as_deref(), Some(word));
        }
    }

    #[test]
    fn stops_at_structural_boundaries() {
        for left in [
            "",
            "Done.",
            "Really?",
            "Stop!\u{201d}",
            "A Title",
            "CHAPTER ONE",
            "Options:",
        ] {
            assert_eq!(stitch(left, "more text."), None, "{left}");
        }
        for right in [
            "  ",
            "The Next Chapter",
            "CHAPTER ONE",
            "section 2",
            "1. item",
            "a) item",
            "ii. item",
            "- item",
            "• item",
        ] {
            assert_eq!(stitch("We crossed the", right), None, "{right}");
        }
    }
}
