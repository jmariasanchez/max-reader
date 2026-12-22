use super::{CStr, Pdf, c_char, c_void};

unsafe extern "C" {
    fn reader_outline(
        doc: *mut c_void,
        visit: unsafe extern "C" fn(*mut c_void, usize, *const c_char),
        context: *mut c_void,
    );
}

unsafe extern "C" fn collect(context: *mut c_void, index: usize, label: *const c_char) {
    // PDFKit lends the UTF-8 label only for this synchronous callback.
    let Ok(label) = unsafe { CStr::from_ptr(label) }.to_str() else {
        return;
    };
    let label = label.split_whitespace().collect::<Vec<_>>().join(" ");
    if !label.is_empty() && !label.contains(char::is_control) {
        let entries = unsafe { &mut *context.cast::<Vec<(usize, String)>>() };
        entries.push((index, label));
    }
}

impl Pdf {
    /// Local bookmarks in outline order, with zero-based page indices.
    pub fn outline(&self) -> Vec<(usize, String)> {
        let mut entries = Vec::new();
        // Native traversal never retains the vector pointer or invokes collect concurrently.
        unsafe { reader_outline(self.doc.as_ptr(), collect, (&raw mut entries).cast()) };
        entries
    }
}

#[cfg(test)]
mod tests {
    use super::Pdf;
    use anyhow::{Result, ensure};
    use std::process::Command;

    #[test]
    fn local_bookmarks_and_embedded_only_navigation() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let helper = dir.path().join("fixture");
        let plain = dir.path().join("plain.pdf");
        let nested = dir.path().join("nested.pdf");
        ensure!(
            Command::new("clang")
                .args([
                    "-fobjc-arc",
                    "tests/pdf_outline.m",
                    "-framework",
                    "Foundation",
                    "-framework",
                    "PDFKit",
                    "-framework",
                    "CoreGraphics",
                    "-o"
                ])
                .arg(&helper)
                .status()?
                .success()
        );
        ensure!(
            Command::new(helper)
                .arg(&plain)
                .arg(&nested)
                .status()?
                .success()
        );
        assert!(Pdf::open(&plain)?.outline().is_empty());
        let pdf = Pdf::open(&nested)?;
        let entries = pdf.outline();
        assert_eq!(
            entries,
            [
                (1, "Part II".into()),
                (0, "Résumé".into()),
                (1, "End".into())
            ]
        );
        for (index, _) in entries {
            assert!(pdf.embedded_text(index)?.trim().is_empty());
        }
        assert!(pdf.embedded_text(pdf.len()).is_err());
        assert!(pdf.embedded_text(usize::MAX).is_err());
        assert!(pdf.engine.is_none());
        Ok(())
    }
}
