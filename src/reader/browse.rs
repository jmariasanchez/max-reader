use super::{jobs::Job, *};
use max_reader::book::Book;
use std::sync::atomic::Ordering;

pub const MAX_HITS: usize = 500;

pub struct Hit {
    pub pos: Position,
    pub snippet: String,
}

enum Update {
    Headings(Vec<(usize, String)>),
    Hits {
        through: usize,
        skipped: usize,
        hits: Vec<Hit>,
    },
}

#[derive(Default)]
pub struct Browse {
    pub headings: Vec<(usize, String)>,
    pub hits: Vec<Hit>,
    pub search: String,
    pub scans: bool,
    pub message: String,
    job: Option<Job<Update>>,
    scanner: jobs::Scanner,
    loaded: bool,
}

fn open(path: Option<PathBuf>) -> anyhow::Result<Book> {
    path.as_deref().map(Book::open).unwrap_or(Ok(Book::Sample))
}

// Search across paragraph/speech boundaries without allocating a second copy
// of a large chapter. Attribute a match to the passage where it begins.
pub(super) fn matching(parts: &[String], i: usize, needle: &str) -> Option<String> {
    let mut folded = parts[i].to_lowercase();
    let start_limit = folded.len();
    if folded.contains(needle) {
        return Some(parts[i].clone());
    }
    if !needle.contains(' ') {
        return None;
    }
    let mut end = i;
    for part in &parts[i + 1..] {
        if folded.len() >= start_limit + needle.len() {
            break;
        }
        folded.push(' ');
        folded.push_str(&part.to_lowercase());
        end += 1;
    }
    folded
        .find(needle)
        .filter(|&start| start < start_limit)
        .map(|_| parts[i..=end].join(" "))
}

impl Browse {
    pub fn clear_book(&mut self) {
        *self = Self {
            scanner: std::mem::take(&mut self.scanner),
            ..Self::default()
        };
    }
    pub fn running(&self) -> bool {
        self.job.is_some()
    }

    pub fn cancel(&mut self) {
        if self.job.take().is_some() {
            self.message = "Stopped".into();
        }
    }

    fn contents(&mut self, path: Option<PathBuf>) {
        self.cancel();
        self.search.clear();
        self.message.clear();
        self.hits.clear();
        if !self.loaded {
            self.message = "Loading contents…".into();
            self.job = Some(self.scanner.submit(move |_, send| {
                send(Update::Headings(open(path)?.contents()));
                Ok(())
            }));
        }
    }

    pub fn run(&mut self, path: Option<PathBuf>, query: &str) {
        if query.trim().is_empty() {
            self.contents(path);
            return;
        }
        self.cancel();
        self.hits.clear();
        self.search = query.split_whitespace().collect::<Vec<_>>().join(" ");
        if self.search.len() > 512 {
            self.message = "Search for a shorter phrase (up to 512 bytes).".into();
            return;
        }
        let needle = self.search.to_lowercase();
        let scans = self.scans;
        self.message = "Searching…".into();
        self.job = Some(self.scanner.submit(move |cancel, send| {
            let mut book = open(path)?;
            let mut hits = Vec::new();
            let mut found = 0;
            let mut skipped = 0;
            let mut last = Instant::now();
            for page in 0..book.count() {
                if cancel.load(Ordering::Acquire) {
                    return Ok(());
                }
                match book.passages(page, scans) {
                    Ok(parts) if !parts.is_empty() => {
                        for phrase in 0..parts.len() {
                            if cancel.load(Ordering::Acquire) {
                                return Ok(());
                            }
                            if let Some(snippet) = matching(&parts, phrase, &needle) {
                                hits.push(Hit {
                                    pos: Position { page, phrase },
                                    snippet,
                                });
                                found += 1;
                                if found == MAX_HITS {
                                    break;
                                }
                            }
                        }
                    }
                    Err(e) if e.is::<max_reader::pdf::OcrUnavailable>() => {
                        send(Update::Hits {
                            through: page,
                            skipped,
                            hits,
                        });
                        return Err(e);
                    }
                    _ => skipped += 1,
                }
                if last.elapsed() >= Duration::from_millis(70)
                    || page + 1 == book.count()
                    || found == MAX_HITS
                {
                    send(Update::Hits {
                        through: page + 1,
                        skipped,
                        hits: std::mem::take(&mut hits),
                    });
                    last = Instant::now();
                }
                if found == MAX_HITS {
                    break;
                }
            }
            Ok(())
        }));
    }

    pub fn poll(&mut self, count: usize) -> bool {
        let mut changed = false;
        while let Some(update) = self.job.as_ref().and_then(Job::poll) {
            changed = true;
            match update {
                Ok(Some(Update::Headings(headings))) => {
                    self.headings = headings;
                    self.loaded = true;
                    self.message.clear();
                }
                Ok(Some(Update::Hits {
                    through,
                    skipped,
                    mut hits,
                })) => {
                    self.hits.append(&mut hits);
                    let n = self.hits.len();
                    self.message = if n == MAX_HITS {
                        format!("First {n} matches. Try a narrower search.")
                    } else {
                        let mut text = format!(
                            "{n} {}  ·  {through} of {count} searched",
                            if n == 1 { "match" } else { "matches" }
                        );
                        if skipped > 0 {
                            text.push_str(&format!("  ·  {skipped} empty or unreadable"));
                        }
                        text
                    };
                }
                Ok(None) => self.job = None,
                Err(e) => {
                    self.job = None;
                    self.message = format!("{e:#}");
                }
            }
        }
        changed
    }
}

impl Reader {
    pub fn contents(&mut self, tx: &mut Tx) {
        self.stop_preview();
        self.panel = Panel::Contents;
        self.browse_text = TextEdit::new("");
        self.browse.run(self.page.path.clone(), "");
        tx.focus("book-query", false);
        tx.scroll_to_instant("book-list", 0., 0.);
    }
    pub fn show_results(&mut self, tx: &mut Tx) {
        if self.browse.hits.is_empty() {
            return;
        }
        self.stop_preview();
        self.panel = Panel::Contents;
        self.browse_text = TextEdit::new(self.browse.search.clone());
        if let Some(index) = self.browse.hits.iter().position(|hit| {
            hit.pos.page == self.page.index && hit.pos.phrase == self.player.index()
        }) {
            tx.scroll_center_unless_visible_in_instant("book-list", format!("destination-{index}"));
        }
    }
    pub fn search_book(&mut self, tx: &mut Tx) {
        if self.panel == Panel::Find {
            self.browse_text = TextEdit::new(self.query.text.clone());
        }
        self.panel = Panel::Contents;
        self.browse
            .run(self.page.path.clone(), &self.browse_text.text);
        tx.scroll_to_instant("book-list", 0., 0.);
    }
    pub(super) fn keep_place(&mut self) {
        self.previous_place = Some(Position {
            page: self.page.index,
            phrase: self.player.index(),
        });
    }
    pub fn return_to_place(&mut self) {
        if let Some(pos) = self.previous_place.take() {
            self.navigate(pos);
        }
    }
    pub fn open_result(&mut self, pos: Position) {
        if pos.page != self.page.index || pos.phrase != self.player.index() {
            self.keep_place();
        }
        self.navigate(pos);
    }
    fn navigate(&mut self, pos: Position) {
        if pos.page == self.page.index && !self.busy() && self.page.read_error.is_none() {
            self.close_panel();
            self.seek(pos.phrase);
        } else {
            self.request(self.page.path.clone(), pos, self.playing());
        }
    }
}
