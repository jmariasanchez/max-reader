use super::*;
use max_reader::{book::Book, speech};
use std::{
    fs,
    process::Command,
    sync::atomic::{AtomicBool, Ordering},
};

#[hegel::test]
fn range_addresses_exactly_the_selected_slice(tc: hegel::TestCase) {
    use hegel::generators as gs;
    let count = tc.draw(gs::integers::<usize>().max_value(128));
    let first = tc.draw(gs::integers::<usize>().max_value(132));
    let last = tc.draw(gs::integers::<usize>().max_value(132));
    let pages: Vec<_> = (1..=count).collect();
    let slice = first
        .checked_sub(1)
        .and_then(|start| pages.get(start..last));
    assert_eq!(
        speech::valid_range(first, last, count),
        slice.is_some_and(|s| !s.is_empty())
    );
    if speech::valid_range(first, last, count) {
        assert!(slice.unwrap().iter().copied().eq(first..=last));
    }
}

#[test]
fn presets_custom_bounds_and_cancel() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let mut rt = ui((650., 510.));
    rt.click("forward");
    settle(&mut rt);
    rt.click("audiobook");
    assert_eq!(rt.state.audiobook_range(), Some((1, 3)));
    rt.click("from-here");
    assert_eq!(rt.state.audiobook_range(), Some((2, 3)));
    rt.click("this-section");
    assert_eq!(rt.state.audiobook_range(), Some((2, 2)));
    for (first, last) in [(0, 2), (2, 1), (1, usize::MAX)] {
        rt.state.set_range(first, last);
        assert_eq!(rt.state.audiobook_range(), None);
    }
    rt.click("range-end");
    rt.paste("wrong");
    assert_eq!(rt.state.audiobook_range(), None);
    rt.click("whole-book");
    assert_eq!(rt.state.audiobook_range(), Some((1, 3)));
    rt.click("save-audiobook");
    rt.resolve_file_dialog(Some(dir.path().join("cancel")))
        .unwrap();
    rt.frame(0.016);
    assert!(rt.state.audio.running());
    rt.click("audio-action");
    finish_jobs(&mut rt);
    assert_eq!(rt.state.audio.message, "Cancelled");
    assert_eq!(fs::read_dir(dir.path())?.count(), 0);
    Ok(())
}

#[test]
#[ignore = "uses real open speech models and the macOS AAC encoder"]
fn range_stays_with_source_across_book_switch() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let other = dir.path().join("other.epub");
    make_book(&other, 2)?;
    let mut rt = ui((1100., 790.));
    rt.state.lib.speed = 150;
    rt.click("forward");
    settle(&mut rt);
    rt.click("audiobook");
    rt.click("from-here");
    rt.click("save-audiobook");
    rt.resolve_file_dialog(Some(dir.path().join("Ferry")))
        .unwrap();
    rt.frame(0.016);
    assert!(rt.state.audio.running());
    rt.state.open_paths(std::slice::from_ref(&other));
    settle(&mut rt);
    assert_eq!(rt.state.page.path.as_ref(), Some(&other));
    finish_jobs(&mut rt);
    assert!(
        rt.state.audio.message.starts_with("Saved"),
        "{}",
        rt.state.audio.message
    );
    let wav = dir.path().join("decoded.wav");
    let decoded = Command::new("/usr/bin/afconvert")
        .args(["-f", "WAVE", "-d", "LEI16"])
        .arg(dir.path().join("Ferry.m4a"))
        .arg(&wav)
        .output()?;
    assert!(decoded.status.success(), "{decoded:?}");
    let mut audio = hound::WavReader::open(wav)?;
    assert_eq!(audio.spec().sample_rate, 24_000);
    assert_eq!(audio.spec().channels, 1);
    assert!(audio.duration() > 24_000 * 15);
    assert!(
        audio
            .samples::<i16>()
            .any(|s| s.unwrap().unsigned_abs() > 500)
    );
    Ok(())
}

#[test]
#[ignore = "uses real open speech models and the macOS AAC encoder"]
fn late_cancel_and_competing_destination_never_publish_partial_audio() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("late.m4a");
    for cancel in [true, false] {
        let flag = AtomicBool::new(false);
        let mut reached_finish = false;
        let result = speech::export_audiobook(&mut Book::Sample, 3..=3, 1, 2., &path, &flag, |s| {
            if s.starts_with("Finishing") {
                reached_finish = true;
                if cancel {
                    flag.store(true, Ordering::Release);
                } else {
                    File::create_new(&path).unwrap().write_all(b"keep").unwrap();
                }
            }
        });
        assert!(reached_finish, "{result:?}");
        assert!(result.is_err());
        assert_eq!(fs::read_dir(dir.path())?.count(), usize::from(!cancel));
        if !cancel {
            assert_eq!(fs::read(&path)?, b"keep");
        }
    }
    Ok(())
}
