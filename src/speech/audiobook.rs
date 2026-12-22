use super::{Engine, Job, VOICES, aac};
use crate::book::Book;
use anyhow::{Context, Result, ensure};
use std::{
    ops::RangeInclusive,
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

/// Only accept nonempty selections of complete, one-based sections.
pub fn valid_range(first: usize, last: usize, count: usize) -> bool {
    first > 0 && first <= last && last <= count
}

/// Stream one-based, inclusive pages or chapters into a new AAC file. The
/// document and synthesizer stay on the caller's thread for the entire export.
pub fn export_audiobook(
    book: &mut Book,
    sections: RangeInclusive<usize>,
    voice: usize,
    speed: f32,
    path: &Path,
    cancel: &AtomicBool,
    mut progress: impl FnMut(String),
) -> Result<()> {
    let first = *sections.start();
    let last = *sections.end();
    ensure!(
        !sections.is_empty() && valid_range(first, last, book.count()),
        "Choose a range between 1 and {}",
        book.count()
    );
    ensure!(voice < VOICES.len(), "Unknown voice");
    ensure!(
        (0.5..=2.5).contains(&speed),
        "Speed must be between 0.5 and 2.5"
    );
    ensure!(
        path.extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("m4a")),
        "Choose a new file ending in .m4a"
    );
    ensure!(!path.try_exists()?, "Output already exists");
    let mut job = Job {
        voice,
        stopped: &|| cancel.load(Ordering::Acquire),
        progress: &mut progress,
    };
    job.check()?;
    let dir = path.parent().context("Invalid output path")?;
    let tmp = tempfile::Builder::new()
        .prefix(".max-reader-")
        .suffix(".m4a")
        .tempfile_in(dir)?
        .into_temp_path();
    let mut engine = Engine::default();
    let mut out: Option<aac::Writer> = None;
    let mut report = Instant::now();
    let total = last - first + 1;
    for number in sections {
        let label = format!(
            "Audiobook  ·  Section {number}  ({}/{total})",
            number - first + 1
        );
        if number == first || number == last || report.elapsed() >= Duration::from_millis(200) {
            job.status(label.clone())?;
            report = Instant::now();
        }
        job.check()?;
        let parts = book
            .passages(number - 1, true)
            .with_context(|| format!("Cannot read section {number}"))?;
        job.check()?;
        if parts.is_empty() {
            continue;
        }
        if let Some(writer) = out.as_mut() {
            // Separate consecutive nonempty sections with 350 ms of silence.
            writer.write(&[0.; 8400])?;
        } else {
            engine.session(&mut job)?;
        }
        // Report model setup once, then use section progress rather than
        // forwarding the playback engine's per-passage preparation events.
        let mut render = Job {
            voice,
            stopped: job.stopped,
            progress: &mut |_| {},
        };
        for (index, part) in parts.iter().enumerate() {
            engine
                .render_text(&mut render, part, speed, |rate, samples| {
                    ensure!(rate == 24_000, "Unexpected speech sample rate: {rate}");
                    let writer = match &mut out {
                        Some(writer) => writer,
                        None => out.insert(aac::Writer::create(&tmp, rate)?),
                    };
                    writer.write(&samples)
                })
                .with_context(|| format!("Section {number}, passage {}", index + 1))?;
            if report.elapsed() >= Duration::from_millis(200) {
                job.status(format!("{label}  ·  Passage {}/{}", index + 1, parts.len()))?;
                report = Instant::now();
            }
        }
    }
    job.status("Finishing audiobook…".into())?;
    out.context("No readable text in this range")?.finish()?;
    job.check()?;
    super::tools::publish(tmp, path)
}
