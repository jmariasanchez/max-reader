use anyhow::Result;
use max_reader::{book::Book, speech};
use std::{fs::File, io::Write, path::Path, sync::atomic::AtomicBool};
use zip::{ZipWriter, write::SimpleFileOptions};

const PROSE: &str = "The last train rolled through the valley.";
const NUMBERS: &str = "Dr. Smith boarded at 7:45 a.m. with 12 bags.";

fn epub(path: &Path, first: &[u8]) -> Result<()> {
    let mut zip = ZipWriter::new(File::create(path)?);
    let options = SimpleFileOptions::default();
    zip.start_file("META-INF/container.xml", options)?;
    zip.write_all(
        br#"<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>"#,
    )?;
    zip.start_file("book.opf", options)?;
    zip.write_all(
        br#"<package><manifest>
        <item id="a" href="a.xhtml" media-type="application/xhtml+xml"/>
        <item id="b" href="b.xhtml" media-type="application/xhtml+xml"/>
        </manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>"#,
    )?;
    for (name, text) in [("a.xhtml", first), ("b.xhtml", NUMBERS.as_bytes())] {
        zip.start_file(name, options)?;
        zip.write_all(br#"<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Trip</title></head><body><p>"#)?;
        zip.write_all(text)?;
        zip.write_all(b"</p></body></html>")?;
    }
    zip.finish()?;
    Ok(())
}

#[test]
fn truncated_zip_fails_at_open() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("trip.epub");
    epub(&path, PROSE.as_bytes())?;
    let mut book = Book::open(&path)?;
    assert_eq!(book.count(), 2);
    assert_eq!(book.section(0)?, PROSE);
    assert_eq!(book.section(1)?, NUMBERS);
    drop(book);
    let file = File::options().write(true).open(&path)?;
    file.set_len(file.metadata()?.len() - 22)?; // remove the ZIP end record
    let error = Book::open(&path).err().expect("accepted truncated archive");
    assert!(error.to_string().contains("Invalid EPUB ZIP"));
    Ok(())
}

fn rejected_chapter(text: &[u8], reason: &str) -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("trip.epub");
    epub(&path, text)?;
    let mut book = Book::open(&path)?;
    let error = book.section(0).expect_err("accepted invalid chapter");
    assert!(error.to_string().contains(reason));
    let page = book.page(Some(path), 0)?;
    assert!(page.phrases.is_empty());
    let message = page.read_error.expect("missing chapter error");
    assert!(message.contains(reason));
    assert!(!message.contains("PRIVATE"));
    assert_eq!(book.section(1)?, NUMBERS);
    Ok(())
}

#[test]
fn invalid_utf8_does_not_expose_prefix() -> Result<()> {
    rejected_chapter(b"PRIVATE text.\xff", "UTF-8")
}

#[test]
fn oversized_xhtml_does_not_expose_prefix() -> Result<()> {
    let mut body = b"PRIVATE text.".to_vec();
    body.resize(32 * 1024 * 1024, b' ');
    rejected_chapter(&body, "too large")
}

#[test]
#[ignore = "requires cached Phonon 31M model and both open voices"]
fn both_open_voices_render_each_chapter_to_non_silent_pcm() -> Result<()> {
    max_reader::set_cache_only(true);
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("trip.epub");
    epub(&path, PROSE.as_bytes())?;
    let mut book = Book::open(&path)?;
    for (index, expected) in [PROSE, NUMBERS].into_iter().enumerate() {
        let passages = book.passages(index, false)?;
        assert_eq!(passages.join(" "), expected);
        for voice in 0..2 {
            let out = dir.path().join(format!("{voice}-{index}.wav"));
            let mut completed = Vec::new();
            speech::export_passages(&passages, voice, 1.0, &out, &AtomicBool::new(false), |n| {
                completed.push(n)
            })?;
            assert_eq!(completed, (1..=passages.len()).collect::<Vec<_>>());
            let mut wav = hound::WavReader::open(out)?;
            let spec = wav.spec();
            assert_eq!(spec.channels, 1);
            assert_eq!(spec.bits_per_sample, 16);
            assert!(spec.sample_rate >= 8000);
            let samples = wav.samples::<i16>().collect::<hound::Result<Vec<_>>>()?;
            assert_eq!(samples.len(), wav.duration() as usize);
            let active = samples.iter().filter(|s| s.unsigned_abs() > 128).count();
            assert!(
                active > spec.sample_rate as usize / 10,
                "voice {voice}, chapter {index}: only {active} active samples"
            );
        }
    }
    Ok(())
}
