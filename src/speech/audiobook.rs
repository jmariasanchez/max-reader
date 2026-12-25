use super::{Engine, Job, VOICES, aac};
use crate::{book::Book, pdf};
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

// A prefetched page retains its original numbering even if its first passage
// has already been voiced as part of the preceding page.
#[derive(Default)]
struct Lookahead {
    next: Option<Vec<String>>,
    joined: bool,
}

impl Lookahead {
    fn section(
        &mut self,
        number: usize,
        allow_join: bool,
        mut read: impl FnMut(usize) -> Result<Vec<String>>,
    ) -> Result<(Vec<String>, bool)> {
        let mut parts = match self.next.take() {
            Some(parts) => parts,
            None => read(number)?,
        };
        let continued = std::mem::take(&mut self.joined);
        if continued {
            parts.remove(0);
        }
        if allow_join
            && let Some(left) = parts.last_mut()
            && pdf::unfinished(left)
        {
            let next = read(number + 1)?;
            if let Some(right) = next.first()
                && let Some(text) = pdf::stitch(left, right)
            {
                *left = text;
                self.joined = true;
            }
            self.next = Some(next);
        }
        Ok((parts, continued))
    }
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
    let mut lookahead = Lookahead::default();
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
        let allow_join = matches!(book, Book::Pdf(_)) && number < last;
        let (parts, continued) = lookahead.section(number, allow_join, |n| {
            book.reading_passages(n - 1, last - 1)
                .with_context(|| format!("Cannot read section {n}"))
        })?;
        job.check()?;
        if parts.is_empty() {
            continue;
        }
        if let Some(writer) = out.as_mut() {
            if !continued {
                writer.write(&[0.; 8400])?;
            }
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
            let index = index + usize::from(continued);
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
                job.status(format!(
                    "{label}  ·  Passage {}/{}",
                    index + 1,
                    parts.len() + usize::from(continued)
                ))?;
                report = Instant::now();
            }
        }
    }
    job.status("Finishing audiobook…".into())?;
    out.context("No readable text in this range")?.finish()?;
    job.check()?;
    super::tools::publish(tmp, path)
}

#[cfg(test)]
#[test]
fn stitched_export_consumes_only_the_continuation_and_respects_range() -> Result<()> {
    let mut plan = Lookahead::default();
    let mut calls = vec![];
    let mut read = |number| {
        calls.push(number);
        Ok(match number {
            2 => vec!["We crossed the".into()],
            3 => vec!["river.".into(), "Then we set off".into()],
            4 => vec![],
            5 => vec!["again at".into()],
            _ => panic!("read outside the export range"),
        })
    };
    for (n, text, continued) in [
        (2, "We crossed the river.", false),
        (3, "Then we set off", true),
        (4, "", false),
        (5, "again at", false),
    ] {
        let (parts, skip_pause) = plan.section(n, n < 5, &mut read)?;
        assert_eq!(parts.join(" "), text);
        assert_eq!(skip_pause, continued);
    }
    assert_eq!(calls, [2, 3, 4, 5]);
    Ok(())
}
