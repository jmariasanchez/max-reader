use crate::{epub::Epub, pdf::Pdf};
use anyhow::{Context, Result, bail, ensure};
use std::{
    path::{Path, PathBuf},
    sync::mpsc::{self, Receiver, Sender},
};
use unicode_segmentation::UnicodeSegmentation;

const SAMPLE: &[(&str, &str)] = &[
    (
        "The last crossing",
        "At ten past midnight the ferry slipped its ropes and began the short journey across the sound. From the upper deck, Elena could see the windows of the town going dark, one by one.\n\nShe had taken this boat a hundred times in daylight. At night the islands seemed to have moved, and a second sky appeared in the water between them.\n\nDown below, the engine settled into a slow, familiar rhythm. A gull turned in the light above the stern.\n\nSomeone at the other end of the deck was playing a tune on a little silver whistle. Elena knew the first few notes, but the rest of the melody was new to her.",
    ),
    (
        "A signal in the dark",
        "The tune stopped just as they passed the lighthouse. For a moment there was no sound but the rush of water against the hull.\n\nThen the same notes came back over the water, thin and clear. The man with the whistle lifted a hand in greeting.\n\n“My sister,” he said. “She keeps the light. We used to do that to find each other in the woods.”\n\nElena watched the beam sweep the water a second time. She thought about the distance a small sound could travel on a quiet night.",
    ),
    (
        "The far shore",
        "The first houses on the far shore appeared as a scattering of amber lights. When the ferry came alongside the pier, the man put the whistle in his coat pocket.\n\nElena walked home by the long road above the harbor. She tried the tune once, then again, until she had it right.\n\nBehind her, the ferry was already turning back toward the islands. This time she knew when to listen.",
    ),
];

pub enum Book {
    Sample,
    Pdf(Pdf),
    Epub(Epub),
}

impl Book {
    pub fn open(path: &Path) -> Result<Self> {
        ensure!(
            path.is_file(),
            "File unavailable. Open it again from its current location."
        );
        match path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str()
        {
            "pdf" => Ok(Self::Pdf(Pdf::open(path)?)),
            "epub" => Ok(Self::Epub(Epub::open(path)?)),
            _ => bail!("Choose a PDF or EPUB file"),
        }
    }

    pub fn count(&self) -> usize {
        match self {
            Self::Sample => SAMPLE.len(),
            Self::Pdf(p) => p.len(),
            Self::Epub(e) => e.len(),
        }
    }

    pub fn section(&mut self, index: usize) -> Result<String> {
        ensure!(index < self.count(), "Section out of range");
        match self {
            Self::Sample => Ok(SAMPLE[index].1.to_owned()),
            Self::Pdf(p) => p.text(index),
            Self::Epub(e) => e.text(index),
        }
    }

    /// Empty means a PDF without an outline. Its page list is generated lazily by the UI.
    pub fn contents(&self) -> Vec<(usize, String)> {
        match self {
            Self::Sample => SAMPLE
                .iter()
                .enumerate()
                .map(|(i, item)| (i, item.0.into()))
                .collect(),
            Self::Epub(e) => (0..e.len()).map(|i| (i, e.label(i))).collect(),
            Self::Pdf(pdf) => pdf.outline(),
        }
    }

    pub fn passages(&mut self, index: usize, ocr: bool) -> Result<Vec<String>> {
        let text = match self {
            Self::Pdf(pdf) if !ocr => pdf.embedded_text(index)?,
            _ => self.section(index)?,
        };
        if matches!(self, Self::Epub(_)) {
            split_passages(text.lines())
        } else {
            phrases(&text)
        }
    }

    pub(crate) fn reading_passages(&mut self, index: usize, last: usize) -> Result<Vec<String>> {
        match self {
            Self::Pdf(pdf) => phrases(&pdf.reading_text(index, last)?),
            _ => self.passages(index, true),
        }
    }

    pub fn page(&mut self, path: Option<PathBuf>, index: usize) -> Result<Page> {
        ensure!(self.count() > 0, "No readable sections");
        let index = index.min(self.count() - 1);
        // A bad chapter or an uncached scan offline should not lock out the book.
        // CLI extraction uses section() directly and still reports a hard error.
        let (phrases, read_error, scan_failed) =
            match self.reading_passages(index, self.count() - 1) {
                Ok(parts) => (parts, None, false),
                Err(e) => (
                    Vec::new(),
                    Some(format!("{e:#}")),
                    matches!(self, Self::Pdf(_)) && !e.is::<crate::pdf::OcrUnavailable>(),
                ),
            };
        let (title, label, kind) = match self {
            Self::Sample => (
                Some("The Night Ferry"),
                SAMPLE[index].0.to_owned(),
                "Sample",
            ),
            Self::Pdf(p) => (p.title(), format!("Page {}", index + 1), "PDF"),
            Self::Epub(e) => (e.title(), e.label(index), "EPUB"),
        };
        let title = title
            .filter(|s| !s.trim().is_empty())
            .or_else(|| path.as_ref()?.file_stem()?.to_str())
            .unwrap_or("Untitled");
        Ok(Page {
            title: title.chars().take(200).collect(),
            label,
            kind,
            path,
            index,
            count: self.count(),
            words_left: remaining_words(&phrases),
            phrases,
            read_error,
            scan_failed,
        })
    }
}

pub struct Page {
    pub title: String,
    pub label: String,
    pub kind: &'static str,
    pub path: Option<PathBuf>,
    pub index: usize,
    pub count: usize,
    pub phrases: Vec<String>,
    pub read_error: Option<String>,
    pub scan_failed: bool,
    words_left: Vec<u32>,
}

// A section has at most 500,000 passages of at most 180 bytes each. Build the
// suffix counts on the loader so dragging the timeline never rescans a chapter.
fn remaining_words(parts: &[String]) -> Vec<u32> {
    let mut tail = 0;
    let mut counts = vec![0; parts.len()];
    for (slot, part) in counts.iter_mut().zip(parts).rev() {
        tail += part.split_whitespace().count() as u32;
        *slot = tail;
    }
    counts
}

impl Page {
    pub fn can_continue(&self, index: usize) -> bool {
        self.kind == "PDF"
            && self.index + 1 < self.count
            && index + 1 == self.phrases.len()
            && crate::pdf::unfinished(&self.phrases[index])
    }

    /// Narration text and the estimated page turn as a fraction of its audio.
    pub fn speech(&self, index: usize, next: Option<&Self>) -> (String, Option<f64>) {
        let left = &self.phrases[index];
        if let Some(next) = next
            && self.can_continue(index)
            && next.index == self.index + 1
            && next.path == self.path
            && next.kind == "PDF"
            && let Some(right) = next.phrases.first()
            && let Some(text) = crate::pdf::stitch(left, right)
        {
            let a = left.chars().count() as f64;
            return (text, Some(a / (a + right.chars().count() as f64)));
        }
        (left.clone(), None)
    }

    /// Estimate from the start of this passage, at 155 English words per minute.
    pub fn seconds_left(&self, phrase: usize, speed_percent: u16) -> u64 {
        let words = self.words_left.get(phrase).copied().unwrap_or_default();
        (u64::from(words) * 6000).div_ceil(155 * u64::from(speed_percent.max(1)))
    }
    pub fn unit(&self) -> &'static str {
        if self.kind == "PDF" {
            "Page"
        } else {
            "Chapter"
        }
    }
    pub fn sample() -> Self {
        Book::Sample.page(None, 0).expect("built-in story")
    }
}

// Keep each speech request short even for a single huge word or unpunctuated scan.
const LIMIT: usize = 180;
fn phrases(text: &str) -> Result<Vec<String>> {
    split_passages(text.split("\n\n"))
}

fn split_passages<'a>(paragraphs: impl Iterator<Item = &'a str>) -> Result<Vec<String>> {
    let mut out = Vec::new();
    for paragraph in paragraphs {
        let mut clean = String::new();
        for word in paragraph.split_whitespace() {
            if !clean.is_empty() {
                clean.push(' ');
            }
            clean.push_str(word);
        }
        for sentence in clean.split_sentence_bounds() {
            let mut rest = sentence.trim();
            while !rest.is_empty() {
                let end = if rest.len() <= LIMIT {
                    rest.len()
                } else {
                    let max = rest.floor_char_boundary(LIMIT);
                    rest[..max].rfind(' ').unwrap_or(max)
                };
                ensure!(out.len() < 500_000, "Too many sentences in one section");
                out.push(rest[..end].to_owned());
                rest = rest[end..].trim_start();
            }
        }
    }
    Ok(out)
}

pub struct Loader {
    jobs: Sender<(u64, Option<PathBuf>, usize)>,
    results: Receiver<(u64, Result<Page>)>,
    generation: u64,
}

impl Loader {
    pub fn spawn() -> Self {
        let (jobs, rx) = mpsc::channel::<(u64, Option<PathBuf>, usize)>();
        let (tx, results) = mpsc::sync_channel(1);
        std::thread::spawn(move || {
            // PDFKit objects never leave their owning thread. Keep just one file open.
            let mut current = None;
            let mut book = Book::Sample;
            while let Ok(first) = rx.recv() {
                let (id, path, index) = rx.try_iter().last().unwrap_or(first);
                let read = || -> Result<Page> {
                    if current != path {
                        book = match &path {
                            Some(p) => Book::open(p)?,
                            None => Book::Sample,
                        };
                        current.clone_from(&path);
                    }
                    book.page(path, index)
                };
                let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(read))
                    .unwrap_or_else(|_| {
                        current = None;
                        book = Book::Sample;
                        Err(anyhow::anyhow!("Cannot decode document"))
                    });
                if tx.send((id, result)).is_err() {
                    break;
                }
            }
        });
        Self {
            jobs,
            results,
            generation: 0,
        }
    }

    pub fn request(&mut self, path: Option<PathBuf>, index: usize) -> Result<()> {
        self.generation += 1;
        self.jobs
            .send((self.generation, path, index))
            .context("Document worker stopped")
    }

    pub fn poll(&self) -> Option<Result<Page>> {
        self.results
            .try_iter()
            .find_map(|(id, result)| (id == self.generation).then_some(result))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use hegel::{TestCase, generators as gs};

    #[hegel::test]
    fn speech_preserves_nonspace_in_order(tc: TestCase) {
        let text = tc.draw(gs::text().max_size(300));
        let text = format!("{text}。\n\n{} {text}", "🍎é".repeat(90));
        let parts = phrases(&text).unwrap();
        assert!(parts.iter().all(|p| !p.is_empty() && p.len() <= LIMIT));
        assert_eq!(
            parts.concat().split_whitespace().collect::<String>(),
            text.split_whitespace().collect::<String>()
        );
    }

    #[test]
    fn loading_skips_superseded_requests() {
        let mut loader = Loader::spawn();
        loader
            .request(Some(PathBuf::from("missing.pdf")), 0)
            .unwrap();
        loader.request(None, 2).unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        loop {
            if let Some(result) = loader.poll() {
                assert_eq!(result.unwrap().index, 2);
                break;
            }
            assert!(std::time::Instant::now() < deadline);
            std::thread::yield_now();
        }
    }
}
