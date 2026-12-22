use anyhow::Result;
use std::{
    fs,
    io::Write,
    path::Path,
    process::{Command, Output},
};
use zip::{ZipWriter, write::SimpleFileOptions};

fn epub(dir: &Path, chapters: &[&[u8]]) -> Result<()> {
    let mut zip = ZipWriter::new(fs::File::create(dir.join("book.epub"))?);
    let options = SimpleFileOptions::default();
    zip.start_file("META-INF/container.xml", options)?;
    zip.write_all(br#"<container><rootfile full-path="book.opf"/></container>"#)?;
    let mut manifest = String::new();
    let mut spine = String::new();
    for (i, chapter) in chapters.iter().enumerate() {
        manifest.push_str(&format!(r#"<item id="c{i}" href="{i}.html"/>"#));
        spine.push_str(&format!(r#"<itemref idref="c{i}"/>"#));
        zip.start_file(format!("{i}.html"), options)?;
        zip.write_all(chapter)?;
    }
    zip.start_file("book.opf", options)?;
    write!(
        zip,
        "<package><manifest>{manifest}</manifest><spine>{spine}</spine></package>"
    )?;
    zip.finish()?;
    Ok(())
}

fn audiobook(dir: &Path, output: &str, args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_max-reader"))
        .current_dir(dir)
        .args(["--offline", "audiobook", "book.epub", output])
        .args(args)
        .output()
        .unwrap()
}

fn published(dir: &Path, args: &[&str], first: usize, last: usize) -> Result<()> {
    let result = audiobook(dir, "out.m4a", args);
    let log = String::from_utf8_lossy(&result.stderr);
    assert!(result.status.success(), "{log}");
    assert!(result.stdout.is_empty());
    assert!(log.contains(&format!("Section {first}  (1/2)")), "{log}");
    assert!(log.contains(&format!("Section {last}  (2/2)")), "{log}");
    let bytes = fs::read(dir.join("out.m4a"))?;
    for atom in [b"ftyp", b"mdat", b"moov"] {
        assert!(bytes.windows(4).any(|w| w == atom), "missing {atom:?}");
    }
    assert_eq!(fs::read_dir(dir)?.count(), 2);
    Ok(())
}

const FIRST: &[u8] = b"<p>The ferry left at dawn.</p>";
const SECOND: &[u8] = b"<p>By noon we had reached the far shore.</p>";
// Keep the entry in the spine but fail UTF-8 decoding when it is read.
const BROKEN: &[u8] = b"\xff";

#[test]
fn whole_book_by_default_and_no_clobber() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let dir = dir.path();
    epub(dir, &[FIRST, SECOND])?;
    published(dir, &[], 1, 2)?;
    let original = fs::read(dir.join("out.m4a"))?;
    let retry = audiobook(dir, "out.m4a", &["--to", "1"]);
    assert!(!retry.status.success());
    assert!(String::from_utf8_lossy(&retry.stderr).contains("Output already exists"));
    assert!(fs::read(dir.join("out.m4a"))? == original);
    assert_eq!(fs::read_dir(dir)?.count(), 2);
    Ok(())
}

#[test]
fn inclusive_range_reads_neither_broken_neighbor() -> Result<()> {
    let dir = tempfile::tempdir()?;
    epub(dir.path(), &[BROKEN, FIRST, SECOND, BROKEN])?;
    published(dir.path(), &["--from", "2", "--to", "3"], 2, 3)
}

#[test]
fn broken_later_chapter_leaves_no_partial_file() -> Result<()> {
    let dir = tempfile::tempdir()?;
    epub(dir.path(), &[FIRST, BROKEN, SECOND])?;
    let result = audiobook(dir.path(), "out.m4a", &[]);
    let log = String::from_utf8_lossy(&result.stderr);
    assert!(!result.status.success(), "{log}");
    assert!(log.contains("Cannot read section 2"), "{log}");
    assert!(!dir.path().join("out.m4a").exists());
    assert_eq!(fs::read_dir(dir.path())?.count(), 1);
    Ok(())
}

#[test]
fn invalid_options_publish_nothing() -> Result<()> {
    let dir = tempfile::tempdir()?;
    epub(dir.path(), &[FIRST, SECOND])?;
    for (name, args, error) in [
        ("out.m4a", &["--from", "0"][..], "range"),
        ("out.m4a", &["--from", "2", "--to", "1"], "range"),
        ("out.m4a", &["--to", "3"], "range"),
        ("out.m4a", &["--voice", "0"], "Voice numbers"),
        ("out.m4a", &["--voice", "999"], "Unknown voice"),
        ("out.m4a", &["--speed", "0.4"], "Speed"),
        ("out.m4a", &["--speed", "2.6"], "Speed"),
        ("out.m4a", &["--speed", "NaN"], "Speed"),
        ("out.wav", &[], ".m4a"),
    ] {
        let result = audiobook(dir.path(), name, args);
        let log = String::from_utf8_lossy(&result.stderr);
        assert!(
            !result.status.success() && log.contains(error),
            "{args:?}: {log}"
        );
        assert_eq!(fs::read_dir(dir.path())?.count(), 1, "{args:?}");
    }
    Ok(())
}
