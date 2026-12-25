use anyhow::{Context, Result, ensure};
use std::{
    cell::RefCell,
    collections::{HashMap, HashSet},
    ffi::{CStr, CString, c_char, c_void},
    os::unix::ffi::OsStrExt,
    path::Path,
    ptr::{self, NonNull},
};

mod layout;
mod ocr;
mod outline;
mod stitch;

pub use ocr::{ocr_cached, prepare_ocr};
pub use stitch::{stitch, unfinished};

/// Batch callers can distinguish missing models from a single unreadable page.
#[derive(Debug)]
pub struct OcrUnavailable;

impl std::fmt::Display for OcrUnavailable {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Cannot start OCR. Verify scan models in Developer mode")
    }
}

unsafe extern "C" {
    fn reader_open(path: *const c_char, count: *mut usize, title: *mut *mut c_char) -> *mut c_void;
    fn reader_text(doc: *mut c_void, index: usize) -> *mut c_char;
    fn reader_pixels(
        doc: *mut c_void,
        index: usize,
        pixels: *mut u8,
        limit: usize,
        w: *mut u32,
        h: *mut u32,
    ) -> bool;
    fn reader_close(doc: *mut c_void);
    fn free(p: *mut c_void);
}

// Native strings are strdup copies, independent of the page's autorelease pool.
unsafe fn take_string(p: *mut c_char) -> Option<String> {
    if p.is_null() {
        return None;
    }
    unsafe {
        let text = CStr::from_ptr(p).to_string_lossy().into_owned();
        free(p.cast());
        Some(text)
    }
}

pub struct Pdf {
    doc: NonNull<c_void>,
    count: usize,
    title: Option<String>,
    margins: RefCell<HashMap<usize, HashSet<String>>>,
    next_scan: Option<(usize, layout::Page)>,
    engine: Option<Box<qppocr::Engine>>,
}

impl Drop for Pdf {
    fn drop(&mut self) {
        unsafe { reader_close(self.doc.as_ptr()) }
    }
}

impl Pdf {
    pub fn open(path: &Path) -> Result<Self> {
        let path = CString::new(path.as_os_str().as_bytes())?;
        let mut count = 0;
        let mut title = ptr::null_mut();
        // reader_open transfers one retain, released only by Drop on this worker.
        let doc = NonNull::new(unsafe { reader_open(path.as_ptr(), &mut count, &mut title) })
            .context("Cannot open PDF (unreadable, empty, or password protected)")?;
        let title = unsafe { take_string(title) }.filter(|s| !s.trim().is_empty());
        Ok(Self {
            doc,
            count,
            title,
            margins: RefCell::default(),
            next_scan: None,
            engine: None,
        })
    }
    pub fn len(&self) -> usize {
        self.count
    }
    pub fn is_empty(&self) -> bool {
        self.count == 0
    }
    pub fn title(&self) -> Option<&str> {
        self.title.as_deref()
    }
    fn embedded_page(&self, index: usize) -> Result<layout::Page> {
        ensure!(index < self.count, "PDF page index {index} out of range");
        let json = unsafe { take_string(reader_text(self.doc.as_ptr(), index)) }
            .context("Cannot read PDF page")?;
        serde_json::from_str(&json).context("Invalid PDF page layout")
    }

    fn narration(&self, index: usize, page: layout::Page) -> String {
        // Include odd/even running heads on direct jumps without scanning the book.
        // Never start OCR for another page. Scans contribute as they are read.
        let mut margins = self.margins.borrow_mut();
        margins.retain(|i, _| i.abs_diff(index) <= 2);
        let keys = page.signatures();
        if !keys.is_empty() {
            for i in index.saturating_sub(2)..self.count.min(index + 3) {
                if i != index {
                    margins.entry(i).or_insert_with(|| {
                        self.embedded_page(i)
                            .map(|p| p.signatures())
                            .unwrap_or_default()
                    });
                }
            }
        }
        margins.insert(index, keys);
        page.narration(index, |key| {
            margins
                .iter()
                .any(|(&i, keys)| i != index && keys.contains(key))
        })
    }

    pub fn embedded_text(&self, index: usize) -> Result<String> {
        Ok(self.narration(index, self.embedded_page(index)?))
    }
    pub fn text(&mut self, index: usize) -> Result<String> {
        self.reading_text(index, index)
    }

    pub(crate) fn reading_text(&mut self, index: usize, last: usize) -> Result<String> {
        let page = self.embedded_page(index)?;
        // A suppressed folio alone must not trigger a scan or reappear through OCR.
        if !page.text.trim().is_empty() || !page.fields.is_empty() {
            return Ok(self.narration(index, page));
        }
        let scan = match self.next_scan.take() {
            Some((i, page)) if i == index => page,
            _ => self.scan(index)?,
        };
        // The first scan's footer might otherwise be spoken before the second
        // scan establishes that it repeats. Never look outside an export range.
        if index < last
            && scan.signatures().iter().any(|key| {
                key.starts_with("b:")
                    && !self.margins.borrow().iter().any(|(&i, keys)| {
                        i != index && i.abs_diff(index) <= 2 && keys.contains(key)
                    })
            })
            && let Ok(next) = self.embedded_page(index + 1)
            && next.text.trim().is_empty()
            && next.fields.is_empty()
            && let Ok(next) = self.scan(index + 1)
        {
            self.margins
                .borrow_mut()
                .insert(index + 1, next.signatures());
            self.next_scan = Some((index + 1, next));
        }
        Ok(self.narration(index, scan))
    }

    fn scan(&mut self, index: usize) -> Result<layout::Page> {
        const LIMIT: usize = 2048;
        let mut pixels = vec![0; LIMIT * LIMIT * 4];
        let (mut w, mut h) = (0, 0);
        // reader_pixels writes at most LIMIT squared four-byte pixels.
        ensure!(
            unsafe {
                reader_pixels(
                    self.doc.as_ptr(),
                    index,
                    pixels.as_mut_ptr(),
                    LIMIT,
                    &mut w,
                    &mut h,
                )
            },
            "Cannot render PDF page for OCR"
        );
        let n = (w * h) as usize;
        // The renderer paints opaque white first. A blank sheet needs no scan engine.
        if pixels[..n * 4].iter().all(|&channel| channel == 255) {
            return Ok(layout::Page::default());
        }
        for i in 0..n {
            pixels.copy_within(i * 4..i * 4 + 3, i * 3);
        }
        pixels.truncate(3 * n);
        let image = qppocr::rgb_from_bytes(w, h, pixels)?;
        let engine = match &self.engine {
            Some(engine) => engine,
            None => self
                .engine
                .insert(Box::new(ocr::load().context(OcrUnavailable)?)),
        };
        let result = engine.run(&image).context("PDF OCR failed")?;
        Ok(ocr::page(result, w, h))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn fixture(dir: &Path) -> Result<Pdf> {
        let helper = dir.join("fixture");
        let book = dir.join("Mixed book.pdf");
        ensure!(
            Command::new("clang")
                .args([
                    "-fobjc-arc",
                    "tests/pdf_fixture.m",
                    "-framework",
                    "CoreGraphics",
                    "-framework",
                    "Foundation",
                    "-framework",
                    "CoreText",
                    "-o"
                ])
                .arg(&helper)
                .status()?
                .success()
        );
        ensure!(Command::new(helper).arg(&book).status()?.success());
        Pdf::open(&book)
    }

    #[test]
    fn lazy_large_pdf() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut pdf = fixture(dir.path())?;
        assert_eq!(pdf.len(), 2000);
        assert_eq!(pdf.title(), Some("Mixed book"));
        assert_eq!(pdf.text(1999)?.trim(), "Chapter 2000");
        assert_eq!(pdf.text(0)?.trim(), "Chapter 1");
        assert!(pdf.text(2000).is_err());
        assert!(pdf.engine.is_none());
        Ok(())
    }

    #[test]
    #[ignore = "downloads the official Tiny models on first use"]
    fn scanned_pages() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut pdf = fixture(dir.path())?;
        for i in [1, 2] {
            let text = pdf.text(i)?;
            eprintln!("OCR: {text:?}");
            assert!(pdf.engine.is_some());
            assert!(text.to_lowercase().contains("library"));
        }
        Ok(())
    }
}
