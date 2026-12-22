use anyhow::Result;
use std::{
    fs,
    io::Write,
    process::{Command, Output},
};
use zip::{ZipWriter, write::SimpleFileOptions};

fn cli(args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_max-reader"))
        .args(args)
        .output()
        .unwrap()
}

#[test]
fn offline_preflight_never_fetches_missing_models() -> Result<()> {
    let home = tempfile::tempdir()?;
    for flag in ["--voices-only", "--ocr-only"] {
        let result = Command::new(env!("CARGO_BIN_EXE_max-reader"))
            .env("HOME", home.path())
            .args(["--offline", "prepare", flag])
            .output()?;
        let log = String::from_utf8_lossy(&result.stderr);
        assert!(!result.status.success(), "{log}");
        assert!(log.contains("Offline mode:"), "{log}");
        assert!(!log.contains("Downloading"), "{log}");
    }
    Ok(())
}

#[test]
fn prepare_open_assets() {
    for (args, voices, ocr) in [
        (&["prepare"][..], true, true),
        (&["prepare", "--voices-only"], true, false),
        (&["prepare", "--ocr-only"], false, true),
    ] {
        let output = cli(args);
        let log = String::from_utf8_lossy(&output.stderr);
        assert!(output.status.success(), "{log}");
        assert!(output.stdout.is_empty());
        for name in ["Reuben (UK)", "Zoey (US)"] {
            assert_eq!(log.contains(name), voices, "{log}");
        }
        assert_eq!(log.contains("Preparing OCR"), ocr);
        assert!(!log.contains("Tilly"));
    }
    assert!(max_reader::pdf::ocr_cached());
    assert!((0..2).all(max_reader::speech::cached));
    assert!(
        !cli(&["prepare", "--voices-only", "--ocr-only"])
            .status
            .success()
    );
}

#[test]
fn export_passages_without_clobbering() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let book = dir.path().join("book.epub");
    let wav = dir.path().join("speech.wav");
    let mut zip = ZipWriter::new(fs::File::create(&book)?);
    let long = "<p>Welcome aboard.</p>".repeat(10_000);
    for (name, data) in [
        (
            "META-INF/container.xml",
            r#"<container><rootfile full-path="book.opf"/></container>"#,
        ),
        (
            "book.opf",
            r#"<package><manifest><item id="a" href="a.html"/><item id="b" href="b.html"/></manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>"#,
        ),
        ("a.html", "<p>Welcome aboard.</p><p>Enjoy the trip.</p>"),
        ("b.html", long.as_str()),
    ] {
        zip.start_file(name, SimpleFileOptions::default())?;
        zip.write_all(data.as_bytes())?;
    }
    zip.finish()?;
    let book = book.to_str().unwrap();
    let wav = wav.to_str().unwrap();
    let output = cli(&["export", book, wav, "--voice", "2"]);
    let log = String::from_utf8_lossy(&output.stderr);
    assert!(output.status.success(), "{log}");
    assert!(output.stdout.is_empty());
    assert!(log.contains("Rendered 2/2 passages"), "{log}");
    let mut reader = hound::WavReader::open(wav)?;
    assert!(reader.samples::<i16>().any(|s| s.unwrap() != 0));
    let original = fs::read(wav)?;
    // Exercise the old size boundary without synthesizing hours of audio.
    let extracted = cli(&["extract", book, "--section", "2"]);
    assert!(extracted.status.success() && extracted.stdout.len() > 128 * 1024);
    let retry = cli(&["export", book, wav, "--section", "2"]);
    assert!(!retry.status.success());
    let log = String::from_utf8_lossy(&retry.stderr);
    assert!(
        log.contains("Exporting 10000 passages") && log.contains("Output already exists"),
        "{log}"
    );
    assert!(fs::read(wav)? == original);
    Ok(())
}
