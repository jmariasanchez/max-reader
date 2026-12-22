use super::*;
use std::process::Command;

fn check(rt: &mut Runtime<Reader>, path: &Path, pos: Position) {
    settle(rt);
    let s = &rt.state;
    assert!(s.error.is_empty(), "{}", s.error);
    assert_eq!(s.page.read_error, None);
    assert_eq!(s.page.path.as_deref(), Some(path));
    assert_eq!((s.page.index, s.player.index()), (pos.page, pos.phrase));
    assert!(!s.playing() && !s.audio.running() && !s.browse.running());
    assert!(rt.elements().len() < 500);
}

#[test]
#[ignore = "silent library endurance run (scripts/soak-library.sh)"]
fn library_switches() -> anyhow::Result<()> {
    let interval = std::env::var("MAX_READER_LIBRARY_INTERVAL_MS")
        .unwrap_or_else(|_| "0".into())
        .parse::<u64>()?;
    let seconds = std::env::var("MAX_READER_LIBRARY_SECONDS")
        .unwrap_or_else(|_| "0".into())
        .parse::<u64>()?;
    let limit = std::env::var("MAX_READER_LIBRARY_ITERATIONS")
        .ok()
        .map(|n| n.parse::<usize>())
        .transpose()?
        .unwrap_or(if seconds == 0 { 1 } else { usize::MAX });
    anyhow::ensure!(limit > 0, "expected a positive iteration count");
    let dir = tempfile::tempdir()?;
    let root = dir.path().canonicalize()?;
    let helper = root.join("fixture");
    let pdf = root.join("mixed.pdf");
    let epub = root.join("long.epub");
    let store = root.join("library.json");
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
    make_book(&epub, 10_000)?;
    let mut rt = ui((1050., 750.));
    rt.state.store = Some(store.clone());
    rt.state.lib = Library::default();
    let start = Instant::now();
    let mut last_log = start;
    let mut saved = [Position::default(); 2];
    for cycle in 1..=limit {
        rt.state.open_paths(std::slice::from_ref(&pdf));
        check(&mut rt, &pdf, saved[0]);
        assert_eq!(rt.state.page.count, 2000);
        // Pages 2 and 3 are scans. Only jump to embedded text.
        rt.state.go(3);
        saved[0].page = 1999 - cycle % 1000;
        rt.state.go(saved[0].page);
        check(&mut rt, &pdf, saved[0]);
        assert_eq!(
            rt.state.page.phrases[0],
            format!("Chapter {}", saved[0].page + 1)
        );
        if cycle == 1 {
            rt.click("bookmark");
        }
        rt.state.browse.run(Some(pdf.clone()), "missing");
        assert!(rt.state.browse.running());
        rt.state.open_paths(std::slice::from_ref(&epub));
        assert!(!rt.state.browse.running());
        check(&mut rt, &epub, saved[1]);
        assert_eq!(rt.state.page.phrases.len(), 10_001);
        rt.state.browse.run(Some(epub.clone()), "water");
        rt.state.browse.run(Some(epub.clone()), "Fin.");
        finish_jobs(&mut rt);
        assert_eq!(rt.state.browse.hits.len(), 1);
        assert_eq!(rt.state.browse.hits[0].pos.phrase, 10_000);
        saved[1].phrase = 10_000 - (cycle - 1) % 5000;
        rt.state.seek(saved[1].phrase);
        check(&mut rt, &epub, saved[1]);
        if cycle == 1 {
            rt.click("bookmark");
        }
        rt.state.lib = Library::load(&store)?;
        assert_eq!(rt.state.lib.books.len(), 2);
        for (path, pos, mark) in [
            (
                &pdf,
                saved[0],
                Position {
                    page: 1998,
                    phrase: 0,
                },
            ),
            (
                &epub,
                saved[1],
                Position {
                    page: 0,
                    phrase: 10_000,
                },
            ),
        ] {
            let entry = rt.state.lib.entry(&Some(path.clone())).unwrap();
            assert_eq!(entry.pos, pos);
            assert_eq!(entry.marks, [mark]);
        }
        rt.state.open_paths(std::slice::from_ref(&pdf));
        check(&mut rt, &pdf, saved[0]);
        let done = cycle == limit || (seconds > 0 && start.elapsed().as_secs() >= seconds);
        if cycle == 1 || done || last_log.elapsed().as_secs() >= 30 {
            let ps = Command::new("/bin/ps")
                .args(["-o", "rss=", "-p", &std::process::id().to_string()])
                .output()?;
            eprintln!(
                "library soak: {cycle} cycles in {:.1}s, RSS {} KiB",
                start.elapsed().as_secs_f64(),
                String::from_utf8_lossy(&ps.stdout).trim()
            );
            last_log = Instant::now();
        }
        if done {
            break;
        }
        if interval > 0 {
            std::thread::sleep(Duration::from_millis(interval));
        }
    }
    Ok(())
}
