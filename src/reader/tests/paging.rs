use super::*;

#[test]
fn stitched_turn_keeps_audio_token_and_original_bookmark_coordinates() {
    let mut s = Reader::sample();
    let mut page = Page::sample();
    page.index = 1;
    page.kind = "PDF";
    page.phrases = vec!["other shore.".into(), "The end.".into()];
    s.next_page = Some(page);
    s.player.seek(s.page.phrases.len() - 1);
    s.player.play();
    let token = s.player.token();
    s.player.pause();
    s.continue_page();
    assert_eq!((s.page.index, s.player.index()), (1, 0));
    assert_eq!(s.player.token(), token);
    assert!(s.paused());
    s.bookmark();
    assert_eq!(s.lib.books[0].marks, [Position { page: 1, phrase: 0 }]);
    s.player.play();
    s.player.finished(token);
    assert_eq!(s.player.index(), 1);
    s.looking_ahead = true;
    s.next_page = Some(Page::sample());
    s.stop();
    assert!(!s.looking_ahead && s.next_page.is_none());
}

#[test]
fn failed_scan_is_skipped_on_turn_but_available_for_retry_on_an_exact_jump() {
    let mut rt = ui((650., 510.));
    let failed = || {
        let mut page = Page::sample();
        page.index = 1;
        page.kind = "PDF";
        page.phrases.clear();
        page.read_error = Some("Cannot render PDF page".into());
        page.scan_failed = true;
        page
    };
    let pending = || Pending {
        phrase: 0,
        autoplay: false,
    };
    rt.state.direction = Some(Direction::Forward);
    rt.state.loaded(failed(), pending());
    settle(&mut rt);
    assert_eq!(rt.state.page.index, 2);
    rt.state.loaded(failed(), pending());
    rt.frame(0.016);
    assert!(rt.find("retry").is_some());
    rt.state.toggle();
    rt.state.toggle();
    settle(&mut rt);
    assert_eq!(rt.state.page.index, 2);
    assert!(rt.state.paused());
}

fn spaced_book(path: &Path) -> anyhow::Result<()> {
    let mut zip = ZipWriter::new(File::create(path)?);
    for (name, text) in [
        ("META-INF/container.xml", "<container><rootfile full-path='book.opf'/></container>"),
        ("book.opf", "<package><manifest><item id='blank' href='blank.html'/><item id='text' href='text.html'/></manifest>
            <spine><itemref idref='blank'/><itemref idref='text'/><itemref idref='blank'/>
            <itemref idref='blank'/><itemref idref='text'/><itemref idref='blank'/></spine></package>"),
        ("blank.html", "<p> </p>"),
        ("text.html", "<p>First passage.</p><p>Second passage.</p>"),
    ] {
        zip.start_file(name, SimpleFileOptions::default())?;
        zip.write_all(text.as_bytes())?;
    }
    zip.finish()?;
    Ok(())
}

#[test]
fn turns_skip_blanks_but_exact_destinations_and_passage_skips_are_distinct() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("blanks.epub");
    spaced_book(&path)?;
    let mut rt = ui((650., 510.));
    rt.state.open_paths(&[path]);
    settle(&mut rt);
    assert!(rt.state.page.phrases.is_empty());
    let (_, y) = rt.find("forward").unwrap();
    assert!(y > 350. && y < rt.find("play").unwrap().1);
    for (key, page, passage) in [
        ("forward", 1, 0),
        ("forward", 4, 0),
        ("previous", 1, 1),
        ("next", 4, 0),
        ("back", 1, 0),
        ("back", 1, 0),
    ] {
        rt.click(key);
        settle(&mut rt);
        assert_eq!(
            (rt.state.page.index, rt.state.player.index()),
            (page, passage)
        );
        assert_eq!(rt.find("forward").unwrap().1, y);
        assert!(!rt.state.playing());
    }
    rt.state.player.play();
    rt.state.open_result(Position { page: 2, phrase: 0 });
    settle(&mut rt);
    assert_eq!(rt.state.page.index, 2);
    assert!(rt.state.page.phrases.is_empty() && !rt.state.playing());
    rt.state.toggle();
    assert!(rt.state.playing() && rt.state.busy());
    rt.state.toggle();
    settle(&mut rt);
    assert_eq!(rt.state.page.index, 4);
    assert!(rt.state.paused() && rt.state.active.is_none());
    rt.click("previous");
    settle(&mut rt);
    assert_eq!((rt.state.page.index, rt.state.player.index()), (1, 1));
    assert!(rt.state.paused() && rt.state.active.is_none());
    Ok(())
}

#[test]
fn narration_ends_before_trailing_blanks_and_replay_skips_the_cover() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("blanks.epub");
    spaced_book(&path)?;
    let mut rt = ui((1100., 790.));
    rt.state
        .request(Some(path), Position { page: 4, phrase: 1 }, false);
    settle(&mut rt);
    rt.state.player.play();
    rt.state.finished(rt.state.player.token());
    settle(&mut rt);
    assert_eq!(rt.state.player.mode(), Mode::Ended);
    assert_eq!(rt.state.page.index, 4);
    assert_eq!(rt.state.lib.books[0].pos, Position::default());
    rt.state.toggle();
    rt.state.toggle();
    settle(&mut rt);
    assert_eq!(rt.state.page.index, 1);
    assert!(rt.state.paused());
    Ok(())
}

#[test]
fn direct_export_ignores_custom_range_and_cancel_is_inert() {
    for size in [(650., 510.), (1100., 790.)] {
        let mut rt = ui(size);
        rt.click("choose-voice");
        assert!(rt.find("prepare-scans").is_none());
        rt.click("close-voices");
        rt.click("audiobook");
        assert!(rt.find("range-start").is_some());
        rt.click("this-section");
        rt.click("close-audiobook");
        for sidebar in [true, false] {
            if !sidebar {
                rt.click("sidebar");
            }
            assert!(rt.find("export").is_none());
            rt.click("export-audiobook");
            assert!(rt.state.panel == Panel::Reading);
            let (_, options) = rt.file_dialog().expect("show the save dialog immediately");
            assert_eq!(options.file_name.as_deref(), Some("The Night Ferry.m4a"));
            rt.resolve_file_dialog(None).unwrap();
            rt.frame(0.016);
            assert!(!rt.state.audio.running());
        }
    }
}
