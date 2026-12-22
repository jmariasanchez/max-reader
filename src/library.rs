use anyhow::{Context, Result, ensure};
use max_reader::{book::Page, speech::available};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{BufWriter, Write},
    path::{Path, PathBuf},
};

#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Debug)]
pub struct Position {
    pub page: usize,
    pub phrase: usize,
}

#[derive(Serialize, Deserialize)]
pub struct Entry {
    pub path: Option<PathBuf>,
    pub title: String,
    pub kind: String,
    pub pos: Position,
    pub count: usize,
    #[serde(default)]
    pub pinned: bool,
    pub marks: Vec<Position>,
}

#[derive(Serialize, Deserialize)]
#[serde(default)]
pub struct Library {
    pub books: Vec<Entry>,
    pub voice: usize,
    pub speed: u16,
    pub size: u16,
    pub dark: bool,
    pub cache_only: bool,
}

impl Default for Library {
    fn default() -> Self {
        Self {
            books: vec![],
            voice: 0,
            speed: 100,
            size: 21,
            dark: false,
            cache_only: false,
        }
    }
}

impl Library {
    pub fn location() -> Result<PathBuf> {
        Ok(dirs::data_local_dir()
            .context("No application support directory")?
            .join("max-reader/library.json"))
    }

    pub fn load(path: &Path) -> Result<Self> {
        if !path.try_exists()? {
            return Ok(Self::default());
        }
        ensure!(
            path.metadata()?.len() < 8 * 1024 * 1024,
            "Library file too large"
        );
        let mut lib: Self = serde_json::from_slice(&fs::read(path)?)?;
        lib.size = lib.size.clamp(15, 31);
        if !available(lib.voice) {
            lib.voice = 0;
        }
        lib.speed = lib.speed.clamp(50, 250);
        Ok(lib)
    }

    pub fn save(&self, path: &Path) -> Result<()> {
        let dir = path.parent().context("Invalid library path")?;
        fs::create_dir_all(dir)?;
        let file = tempfile::NamedTempFile::new_in(dir)?;
        // This runs between spoken passages. Avoid a syscall per JSON token.
        {
            let mut writer = BufWriter::with_capacity(64 * 1024, file.as_file());
            serde_json::to_writer(&mut writer, self)?;
            writer.flush()?;
        }
        ensure!(
            file.as_file().metadata()?.len() < 8 * 1024 * 1024,
            "Library full"
        );
        file.persist(path)?;
        Ok(())
    }

    pub fn entry(&self, path: &Option<PathBuf>) -> Option<&Entry> {
        self.books.iter().find(|b| &b.path == path)
    }

    pub fn forget(&mut self, path: &Path) {
        self.books.retain(|book| book.path.as_deref() != Some(path));
    }

    pub fn relocate(&mut self, old: &Path, new: PathBuf) -> Result<Position> {
        ensure!(
            old == new
                || !self
                    .books
                    .iter()
                    .any(|book| book.path.as_ref() == Some(&new)),
            "That book is already in your library."
        );
        let book = self
            .books
            .iter_mut()
            .find(|book| book.path.as_deref() == Some(old))
            .context("Book no longer in library")?;
        book.path = Some(new);
        Ok(book.pos)
    }

    pub fn remember(&mut self, page: &Page, phrase: usize) {
        let (marks, pinned) = self
            .books
            .iter()
            .position(|b| b.path == page.path)
            .map(|i| {
                let old = self.books.remove(i);
                (old.marks, old.pinned)
            })
            .unwrap_or_default();
        self.books.insert(
            0,
            Entry {
                path: page.path.clone(),
                title: page.title.clone(),
                kind: page.kind.to_owned(),
                pos: Position {
                    page: page.index,
                    phrase,
                },
                count: page.count,
                marks,
                pinned,
            },
        );
    }

    pub fn bookmark(&mut self, page: &Page, phrase: usize) {
        self.remember(page, phrase);
        let book = &mut self.books[0];
        if let Some(i) = book.marks.iter().position(|&m| m == book.pos) {
            book.marks.remove(i);
        } else {
            book.marks.insert(0, book.pos);
        }
    }
}

#[cfg(test)]
#[test]
fn large_library_progress_survives_a_rejected_save() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("library.json");
    let mut lib = Library::default();
    for index in 0..5000 {
        lib.books.push(Entry {
            path: Some(format!("/examples/books/{index}.epub").into()),
            title: format!("Volume {index}"),
            kind: "EPUB".into(),
            pos: Position::default(),
            count: 1250,
            pinned: false,
            marks: vec![],
        });
    }
    lib.books[0].marks = (0..10_000)
        .map(|phrase| Position { page: 1, phrase })
        .collect();
    let mut timings = Vec::new();
    for phrase in 1..=5 {
        lib.books[0].pos.phrase = phrase;
        let start = std::time::Instant::now();
        lib.save(&file)?;
        timings.push(start.elapsed());
    }
    timings.sort();
    eprintln!(
        "Median save of {} bytes: {:?}",
        file.metadata()?.len(),
        timings[2]
    );
    lib.books[0].title = "x".repeat(8 * 1024 * 1024);
    assert!(lib.save(&file).is_err());
    let restored = Library::load(&file)?;
    assert_eq!(restored.books.len(), 5000);
    assert_eq!(restored.books[0].title, "Volume 0");
    assert_eq!(restored.books[0].marks.len(), 10_000);
    assert_eq!(restored.books[0].pos.phrase, 5);
    assert_eq!(fs::read_dir(dir.path())?.count(), 1);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn positions_and_bookmarks_survive_reopening_without_book_text() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("library.json");
        let mut lib = Library::load(&path)?;
        let page = Page::sample();
        lib.bookmark(&page, 3);
        lib.remember(&page, 4);
        lib.save(&path)?;
        assert!(!fs::read_to_string(&path)?.contains(&page.phrases[0]));
        let mut restored = Library::load(&path)?;
        assert_eq!(restored.books[0].pos.phrase, 4);
        assert_eq!(restored.books[0].marks[0].phrase, 3);
        restored.bookmark(&page, 3);
        assert!(restored.books[0].marks.is_empty());
        Ok(())
    }
}

#[cfg(test)]
mod shelf_tests {
    use super::*;

    #[test]
    fn legacy_pins_and_moved_bookmarks_round_trip() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let library = dir.path().join("library.json");
        fs::write(
            &library,
            r#"{"books":[{"path":"old.pdf","title":"Old","kind":"PDF","pos":{"page":0,"phrase":2},"count":1,"marks":[{"page":0,"phrase":1}]}]}"#,
        )?;
        let mut lib = Library::load(&library)?;
        assert!(!lib.books[0].pinned);
        lib.books[0].pinned = true;
        let mut page = Page::sample();
        page.path = Some("new.pdf".into());
        let pos = lib.relocate(Path::new("old.pdf"), "new.pdf".into())?;
        assert_eq!(pos.phrase, 2);
        lib.remember(&page, 3);
        lib.save(&library)?;
        let restored = Library::load(&library)?;
        assert_eq!(restored.books.len(), 1);
        let entry = restored.entry(&page.path).unwrap();
        assert!(entry.pinned);
        assert_eq!(entry.marks[0].phrase, 1);
        Ok(())
    }

    #[test]
    fn collisions_and_forget_leave_other_books_and_files_intact() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let a = dir.path().join("book.pdf");
        let b = dir.path().join("other/book.pdf");
        fs::write(&a, b"untouched")?;
        let mut lib = Library::default();
        let mut page = Page::sample();
        lib.remember(&page, 0);
        for path in [&a, &b] {
            page.path = Some(path.clone());
            lib.remember(&page, 1);
        }
        assert!(lib.relocate(&a, b.clone()).is_err());
        assert!(lib.entry(&Some(a.clone())).is_some());
        lib.forget(&a);
        assert_eq!(lib.books.len(), 2);
        assert_eq!(lib.books[0].path.as_ref(), Some(&b));
        assert!(lib.books[1].path.is_none());
        assert_eq!(fs::read(a)?, b"untouched");
        Ok(())
    }
}
