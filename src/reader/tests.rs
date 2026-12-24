use super::*;
use rune::{Env, Runtime};
use std::{fs::File, io::Write};
use zip::{ZipWriter, write::SimpleFileOptions};

mod accessibility;
mod audiobook;
mod focus;
mod paging;
mod soak;

#[test]
fn large_shelves_and_bookmark_sets_mount_visible_rows_only() {
    let mut rt = ui((1100., 790.));
    rt.state.lib.books[0].marks = (0..10_000)
        .map(|phrase| Position { page: 0, phrase })
        .collect();
    for i in 1..=5000 {
        rt.state.lib.books.push(crate::library::Entry {
            path: Some(PathBuf::from(format!("{i}.epub"))),
            title: format!("Story {i}"),
            kind: "EPUB".into(),
            pos: Position::default(),
            count: 12,
            pinned: false,
            marks: vec![],
        });
    }
    rt.frame(0.016);
    rt.click("manage");
    assert!(rt.elements().len() < 600);
    rt.click("shelf-query");
    rt.paste("Story 5000");
    rt.frame(0.016);
    rt.click("pin-5000");
    assert!(rt.state.lib.books[5000].pinned);
    assert!(rt.elements().len() < 300);
}

#[test]
fn paused_remote_skip_survives_chapter_boundaries_without_starting_audio() {
    use crate::media::Command::*;
    let mut rt = ui((960., 700.));
    let last = rt.state.page.phrases.len() - 1;
    rt.state.player.seek(last);
    rt.state.player.play();
    rt.state.media_command(Pause);
    rt.state.media_command(Next);
    assert!(rt.state.busy() && rt.state.paused());
    settle(&mut rt);
    assert_eq!(rt.state.page.index, 1);
    assert_eq!(rt.state.player.mode(), Mode::Paused);
    assert!(rt.state.active.is_none());
    rt.state.media_command(Previous);
    settle(&mut rt);
    assert_eq!(rt.state.page.index, 0);
    assert_eq!(rt.state.player.index(), last);
    assert!(rt.state.paused() && rt.state.active.is_none());
    rt.state.media_command(Next);
    rt.state.stop();
    assert!(!rt.state.paused());
}

#[test]
fn only_newest_search_runs_after_blocking_page() -> anyhow::Result<()> {
    use std::sync::mpsc::channel;
    let (started, wait) = channel();
    let (resume, blocked) = channel();
    let mut scanner = jobs::Scanner::default();
    let first = scanner.submit::<()>(move |_, _| {
        started.send(())?;
        blocked.recv_timeout(Duration::from_secs(5))?;
        Ok(())
    });
    wait.recv_timeout(Duration::from_secs(5))?;
    drop(first);
    let (record, observed) = channel();
    let _queries = (0..100)
        .map(|index| {
            let record = record.clone();
            scanner.submit::<()>(move |_, _| {
                record.send(index)?;
                Ok(())
            })
        })
        .collect::<Vec<_>>();
    resume.send(())?;
    assert_eq!(observed.recv_timeout(Duration::from_secs(5))?, 99);
    Ok(())
}

#[test]
fn search_results_can_be_revisited_without_rescanning() {
    let mut rt = ui((650., 510.));
    rt.click("browse-book");
    rt.click("book-query");
    rt.paste("Elena");
    rt.click("book-search");
    finish_jobs(&mut rt);
    let hits = rt.state.browse.hits.len();
    assert!(hits >= 3);
    rt.click("destination-1");
    settle(&mut rt);
    rt.click("return-results");
    assert_eq!(rt.state.browse_text.text, "Elena");
    assert!(!rt.state.browse.running());
    assert_eq!(rt.state.browse.hits.len(), hits);
    rt.click("show-contents");
    finish_jobs(&mut rt);
    assert!(rt.state.browse.hits.is_empty());
}

#[hegel::test]
fn section_time_decreases_with_progress_and_speed(tc: hegel::TestCase) {
    use hegel::generators as gs;
    let page = Page::sample();
    let i = tc.draw(gs::integers::<usize>().max_value(page.phrases.len() - 1));
    let speed = tc.draw(gs::integers::<u16>().min_value(50).max_value(250));
    let expected = page.phrases[i..]
        .iter()
        .flat_map(|p| p.split_whitespace())
        .count() as u64;
    let seconds = page.seconds_left(i, speed);
    assert_eq!(seconds, (expected * 6000).div_ceil(155 * u64::from(speed)));
    assert!(seconds >= page.seconds_left(i + 1, speed));
    assert!(seconds >= page.seconds_left(i, speed + 1));
    assert_eq!(page.seconds_left(page.phrases.len(), speed), 0);
}

fn ui(size: (f32, f32)) -> Runtime<Reader> {
    let mut rt = Runtime::new(
        Reader::sample(),
        crate::view::window,
        size,
        Env::new(false, 1.),
    );
    rt.poll = Some(Reader::tick);
    rt.on_key = Some(Reader::key);
    rt.frame(0.);
    rt
}
fn settle(rt: &mut Runtime<Reader>) {
    let end = Instant::now() + Duration::from_secs(10);
    while rt.state.busy() {
        assert!(Instant::now() < end, "worker timeout");
        std::thread::sleep(Duration::from_millis(5));
        rt.frame(0.016);
    }
    rt.frame(0.016);
}
#[test]
fn rune_controls_at_both_window_sizes() {
    for size in [(1100., 790.), (650., 510.)] {
        let mut rt = ui(size);
        rt.click("next");
        assert_eq!(rt.state.player.index(), 1);
        rt.click("bookmark");
        assert_eq!(rt.state.lib.books[0].marks[0].phrase, 1);
        rt.click("choose-voice");
        rt.click("voice-1");
        assert_eq!(rt.state.lib.voice, 1);
        rt.click("faster");
        assert_eq!(rt.state.lib.speed, 110);
        rt.click("theme");
        assert!(rt.state.lib.dark);
        rt.click("timer");
        assert_eq!(rt.state.minutes(), 15);
        rt.click("forward");
        settle(&mut rt);
        assert_eq!(rt.state.page.index, 1);
        rt.click("mark-0");
        settle(&mut rt);
        assert_eq!((rt.state.page.index, rt.state.player.index()), (0, 1));
        rt.click("sidebar");
        assert!(!rt.state.sidebar);
        rt.click("search");
        rt.paste("whistle");
        rt.click("find-next");
        assert!(rt.state.page.phrases[rt.state.player.index()].contains("whistle"));
        rt.click("close-find");
        rt.click("progress");
        assert_eq!(rt.state.player.index(), rt.state.page.phrases.len() / 2);
    }
}

#[test]
fn ui_loads_and_seeks_long_epub_and_recovers_from_error() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("long book.epub");
    let mut zip = ZipWriter::new(File::create(&path)?);
    for (name,data) in [("META-INF/container.xml","<container><rootfile full-path='book.opf'/></container>".into()),
        ("book.opf","<package><manifest><item id='s' href='s.html'/></manifest><spine><itemref idref='s'/></spine></package>".into()),
        ("s.html","<p>Clouds drifted across the sky.</p>".repeat(10000)+"<p>This is the end.</p>")]{
        zip.start_file(name, SimpleFileOptions::default())?; zip.write_all(data.as_bytes())?;
    }
    zip.finish()?;
    let mut rt = ui((1000., 700.));
    rt.state.open_paths(&[path]);
    settle(&mut rt);
    assert!(rt.state.error.is_empty(), "{}", rt.state.error);
    assert_eq!(rt.state.page.phrases.len(), 10001);
    assert!(
        rt.elements().len() < 500,
        "must not mount the entire chapter"
    );
    rt.state.seek(10000);
    rt.frame(0.016);
    rt.frame(0.016);
    rt.try_click("line-10000").unwrap();
    assert_eq!(rt.state.player.index(), 10000);
    rt.state.open_paths(&[dir.path().join("missing.pdf")]);
    settle(&mut rt);
    assert!(!rt.state.error.is_empty());
    assert_eq!(rt.state.page.kind, "EPUB");
    assert_eq!(rt.state.player.index(), 10000);
    Ok(())
}

#[test]
fn pause_drain_is_consumed_once_and_cancelled_on_seek() {
    let mut s = Reader::sample();
    let last = s.page.phrases.len() - 1;
    s.player.seek(last);
    s.player.play();
    s.player.pause();
    let id = s.player.token();
    s.finished(id);
    assert_eq!(s.drained, Some(id));
    s.seek(1);
    assert!(s.drained.is_none());
    s.finished(id);
    assert_eq!(s.player.index(), 1);
    s.seek(last);
    s.finished(s.player.token());
    s.toggle();
    assert!(s.busy() && s.playing());
    s.toggle();
    assert!(!s.playing());
    s.stop();
    assert!(!s.busy());
}

#[test]
fn unreadable_chapter_allows_retry_and_moving_on() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("damaged.epub");
    let mut zip = ZipWriter::new(File::create(&path)?);
    for (name, data) in [
        ("META-INF/container.xml", b"<container><rootfile full-path='book.opf'/></container>".as_slice()),
        ("book.opf", b"<package><manifest><item id='a' href='a.html'/><item id='b' href='b.html'/></manifest><spine><itemref idref='a'/><itemref idref='b'/></spine></package>"),
        ("a.html", b"\xff"),
        ("b.html", b"<h1>Heading</h1><p>Readable text.</p>"),
    ] {
        zip.start_file(name, SimpleFileOptions::default())?;
        zip.write_all(data)?;
    }
    zip.finish()?;
    let mut rt = ui((950., 700.));
    rt.state.request(Some(path), Position::default(), true);
    settle(&mut rt);
    assert!(!rt.state.playing());
    assert!(rt.state.page.read_error.is_some());
    rt.click("retry");
    settle(&mut rt);
    rt.click("forward");
    settle(&mut rt);
    assert_eq!(rt.state.page.phrases, ["Heading", "Readable text."]);
    Ok(())
}

#[test]
fn sleep_expiry_stops_pending_playback() {
    let mut rt = ui((950., 700.));
    for minutes in [15, 30, 60, 0, 15] {
        rt.click("timer");
        assert_eq!(rt.state.minutes(), minutes);
    }
    rt.state.pending = Some(Pending {
        phrase: 0,
        autoplay: true,
    });
    rt.state.timer = Some((Instant::now(), 15));
    rt.frame(0.016);
    assert!(!rt.state.playing());
    assert_eq!(rt.state.minutes(), 0);
    assert_eq!(rt.state.status, "Sleep timer ended");
}

fn finish_jobs(rt: &mut Runtime<Reader>) {
    let end = Instant::now() + Duration::from_secs(45);
    while rt.state.audio.running() || rt.state.browse.running() {
        assert!(Instant::now() < end, "timeout waiting for background work");
        std::thread::sleep(Duration::from_millis(5));
        rt.frame(0.016);
    }
    rt.frame(0.016);
}

#[test]
fn contents_and_search_jump_across_chapters() {
    for size in [(1100., 790.), (650., 510.)] {
        let mut rt = ui(size);
        rt.click("browse-book");
        finish_jobs(&mut rt);
        assert_eq!(rt.state.browse.headings.len(), 3);
        rt.click("destination-1");
        settle(&mut rt);
        assert_eq!(rt.state.page.index, 1);
        rt.click("browse-book");
        rt.click("book-query");
        rt.paste("harbor");
        rt.click("book-search");
        finish_jobs(&mut rt);
        assert_eq!(rt.state.browse.hits.len(), 1);
        rt.click("destination-0");
        settle(&mut rt);
        assert_eq!(rt.state.page.index, 2);
        assert!(rt.state.page.phrases[rt.state.player.index()].contains("harbor"));
        rt.click("manage");
        rt.click("pin-0");
        assert!(rt.state.lib.books[0].pinned);
        rt.click("close-shelf");
        assert!(rt.state.panel == Panel::Reading);
    }
}

fn make_book(path: &Path, sentences: usize) -> anyhow::Result<()> {
    let mut zip = ZipWriter::new(File::create(path)?);
    for (name,data) in [
        ("META-INF/container.xml", "<container><rootfile full-path='book.opf'/></container>".into()),
        ("book.opf", "<package><manifest><item id='a' href='a.html'/></manifest><spine><itemref idref='a'/></spine></package>".into()),
        ("a.html", "<p>Water and light.</p>".repeat(sentences) + "<p>Fin.</p>"),
    ] {
        zip.start_file(name, SimpleFileOptions::default())?;
        zip.write_all(data.as_bytes())?;
    }
    zip.finish()?;
    Ok(())
}

#[test]
fn bounded_search_relocation_and_metadata_only_forget() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let original = dir.path().join("one.epub");
    let replacement = dir.path().join("two.epub");
    make_book(&original, 2000)?;
    std::fs::copy(&original, &replacement)?;
    let mut rt = ui((1040., 740.));
    rt.state.open_paths(std::slice::from_ref(&original));
    settle(&mut rt);
    rt.state.seek(12);
    rt.click("bookmark");
    rt.click("search");
    rt.paste("water");
    rt.click("find-all");
    finish_jobs(&mut rt);
    assert_eq!(rt.state.browse.hits.len(), browse::MAX_HITS);
    assert!(rt.elements().len() < 500);
    rt.state.browse.run(rt.state.page.path.clone(), "water");
    rt.state.browse.run(rt.state.page.path.clone(), "Fin.");
    finish_jobs(&mut rt);
    assert_eq!(rt.state.browse.hits.len(), 1);
    assert_eq!(rt.state.browse.hits[0].pos.phrase, 2000);
    rt.click("manage");
    rt.click("pin-0");
    rt.click("locate-0");
    rt.resolve_file_dialog(Some(dir.path().join("does not exist.epub")))
        .unwrap();
    rt.frame(0.016);
    settle(&mut rt);
    assert_eq!(
        rt.state.lib.books[0].path.as_ref(),
        Some(&original.canonicalize()?)
    );
    rt.click("manage");
    rt.click("locate-0");
    rt.resolve_file_dialog(Some(replacement.clone())).unwrap();
    rt.frame(0.016);
    settle(&mut rt);
    assert_eq!(
        rt.state.page.path.as_ref(),
        Some(&replacement.canonicalize()?)
    );
    assert!(rt.state.lib.books[0].pinned);
    assert_eq!(rt.state.lib.books[0].marks[0].phrase, 12);
    assert_eq!(rt.state.player.index(), 12);
    rt.click("manage");
    rt.click("forget-0");
    rt.click("cancel-forget");
    assert_eq!(rt.state.lib.books.len(), 2);
    rt.click("forget-0");
    rt.click("confirm-forget");
    settle(&mut rt);
    assert_eq!(rt.state.lib.books.len(), 1);
    assert!(rt.state.page.path.is_none());
    assert_eq!(std::fs::read(&original)?, std::fs::read(&replacement)?);
    Ok(())
}

#[test]
#[ignore = "uses the real speech models"]
fn verify_voices_and_export_while_navigating() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let output = dir.path().join("listen.wav");
    let mut rt = ui((1080., 770.));
    rt.click("choose-voice");
    rt.click("prepare");
    finish_jobs(&mut rt);
    assert!(
        rt.state.audio.message.contains("verified"),
        "{}",
        rt.state.audio.message
    );
    rt.click("audio-action");
    rt.click("close-voices");
    rt.click("export");
    rt.resolve_file_dialog(Some(output.clone())).unwrap();
    rt.frame(0.016);
    assert!(rt.state.audio.running());
    rt.click("forward");
    settle(&mut rt);
    assert_eq!(rt.state.page.index, 1);
    finish_jobs(&mut rt);
    assert!(
        rt.state.audio.message.starts_with("Saved"),
        "{}",
        rt.state.audio.message
    );
    let reader = hound::WavReader::open(&output)?;
    assert_eq!(reader.spec().sample_rate, 24000);
    assert!(reader.duration() > 24000 * 8);
    let cancelled = dir.path().join("cancelled.wav");
    rt.click("export");
    rt.resolve_file_dialog(Some(cancelled.clone())).unwrap();
    rt.frame(0.016);
    rt.click("audio-action");
    finish_jobs(&mut rt);
    assert!(!cancelled.exists());
    assert_eq!(rt.state.audio.message, "Cancelled");
    Ok(())
}

#[test]
fn return_after_search_and_preserve_panel_on_autoplay() {
    let mut rt = ui((900., 720.));
    rt.state.seek(3);
    rt.state.open_result(Position { page: 2, phrase: 1 });
    settle(&mut rt);
    assert_eq!(rt.state.page.index, 2);
    rt.click("return-place");
    settle(&mut rt);
    assert_eq!((rt.state.page.index, rt.state.player.index()), (0, 3));
    assert!(rt.state.previous_place.is_none());
    rt.click("browse-book");
    finish_jobs(&mut rt);
    let s = &mut rt.state;
    s.player.seek(s.page.phrases.len() - 1);
    s.player.play();
    s.finished(s.player.token());
    assert!(s.playing() && s.busy());
    assert!(s.panel == Panel::Contents);
    s.toggle();
    settle(&mut rt);
    assert!(rt.state.panel == Panel::Contents);
    assert_eq!(rt.state.page.index, 1);
}

#[test]
fn system_transport_ignores_late_commands_and_respects_pause() {
    use crate::media::Command::*;
    let mut s = Reader::sample();
    s.media_command(Play);
    assert!(!s.playing());
    s.player.play();
    s.media_command(Play);
    s.media_command(Pause);
    s.media_command(Pause);
    assert_eq!(s.player.mode(), Mode::Paused);
    s.media_command(Next);
    assert_eq!(s.player.index(), 1);
    s.media_command(Previous);
    assert_eq!(s.player.index(), 0);
    s.stop();
    s.media_command(Toggle);
    assert_eq!(s.player.mode(), Mode::Idle);
}

#[hegel::test]
fn search_finds_unicode_across_speech_boundaries(tc: hegel::TestCase) {
    use hegel::generators as gs;
    let prefix = tc.draw(gs::text().max_size(40));
    let suffix = tc.draw(gs::text().max_size(40));
    let parts = vec![
        format!("{prefix} ferrY"),
        "îles".into(),
        format!("海 {suffix}"),
    ];
    let query = "ferry îles 海";
    let text = browse::matching(&parts, 0, query).unwrap();
    assert!(text.to_lowercase().contains(query));
    assert!(
        browse::matching(&parts, 0, "îles 海").is_none()
            || prefix.to_lowercase().contains("îles 海")
    );
}

#[test]
#[ignore = "uses real OCR models and a mixed 2,000-page PDF"]
fn scan_search_requires_opt_in_and_returns_to_source() -> anyhow::Result<()> {
    use std::process::Command;
    let dir = tempfile::tempdir()?;
    let helper = dir.path().join("fixture");
    let pdf = dir.path().join("mixed.pdf");
    assert!(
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
    assert!(Command::new(helper).arg(&pdf).status()?.success());
    let mut rt = ui((1050., 750.));
    rt.click("choose-voice");
    rt.click("prepare-scans");
    finish_jobs(&mut rt);
    assert!(rt.state.audio.message.contains("verified"));
    rt.click("audio-action");
    rt.state.open_paths(&[pdf]);
    settle(&mut rt);
    rt.click("browse-book");
    finish_jobs(&mut rt);
    assert!(rt.elements().len() < 500);
    rt.click("book-query");
    rt.paste("library");
    rt.click("book-search");
    finish_jobs(&mut rt);
    assert!(rt.state.browse.hits.is_empty());
    rt.click("scan-search");
    finish_jobs(&mut rt);
    assert_eq!(rt.state.browse.hits.len(), 2);
    rt.click("destination-1");
    settle(&mut rt);
    assert_eq!(rt.state.page.index, 2);
    assert!(rt.state.page.phrases[0].to_lowercase().contains("library"));
    rt.click("return-place");
    settle(&mut rt);
    assert_eq!(rt.state.page.index, 0);
    Ok(())
}
