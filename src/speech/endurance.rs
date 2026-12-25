//! Drain the real playback queue into memory instead of a hardware device.
use super::*;
use std::time::Instant;

#[test]
#[ignore = "requires cached or downloadable Phonon weights, run in release mode"]
fn silent_playback() -> Result<()> {
    let seconds = std::env::var("MAX_READER_SOAK_SECONDS")
        .unwrap_or_else(|_| "0".into())
        .parse::<u64>()?;
    let mut engine = Engine::default();
    let phrases = crate::book::Page::sample().phrases;
    let started = Instant::now();
    let mut count = 0;
    let mut last_report = started;
    let mut total = 0u64;
    while count < OPEN_VOICES || started.elapsed().as_secs() < seconds {
        let (tx, rx) = mpsc::channel();
        let req = Request {
            token: count as u64,
            turn: None,
            voice: (count + count / phrases.len()) % OPEN_VOICES,
            text: phrases[count % phrases.len()].clone(),
            speed: [1., 1.25, 0.75, 2., 0.5, 2.5][count % 6],
            control: Arc::default(),
            events: Some(tx),
        };
        req.control.lock().unwrap().pause(true);
        let (sink, mut samples) = Sink::new();
        let control = req.control.clone();
        let consumer = thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(120);
            let mut energy = 0.;
            let mut frames = 0;
            let mut resumed = false;
            loop {
                if Instant::now() > deadline {
                    control.lock().unwrap().stop();
                    anyhow::bail!("playback stalled");
                }
                if !resumed {
                    let mut state = control.lock().unwrap();
                    if let Some(sink) = &state.sink
                        && !sink.empty()
                    {
                        assert!(sink.is_paused());
                        assert!(samples.by_ref().take(480).all(|s| s == 0.));
                        state.pause(false);
                        resumed = true;
                    }
                    if state.stopped {
                        break;
                    }
                }
                if resumed {
                    let mut n = 0;
                    for sample in samples.by_ref().take(480) {
                        energy += f64::from(sample).powi(2);
                        n += 1;
                    }
                    frames += n;
                    if n == 0 {
                        break;
                    }
                }
                thread::sleep(Duration::from_millis(if seconds == 0 || !resumed {
                    1
                } else {
                    20
                }));
            }
            ensure!(
                frames > 12000 && energy.is_finite() && energy > 0.1,
                "silent or invalid audio"
            );
            Ok(frames)
        });
        let result = playback(&mut engine, &req, &AtomicBool::new(false), || Ok(sink));
        req.control.lock().unwrap().stop();
        let drained = consumer.join().unwrap();
        result?;
        total += drained?;
        assert_eq!(
            rx.try_iter()
                .filter(|ev| matches!(ev, Event::Started(t) if *t == req.token))
                .count(),
            1
        );
        count += 1;
        if count <= 2 || last_report.elapsed() >= Duration::from_secs(60) {
            eprintln!(
                "{}s: {count} passages, {total} frames, last speaker {} at {}x",
                started.elapsed().as_secs(),
                VOICES[req.voice],
                req.speed
            );
            last_report = Instant::now();
        }
    }
    eprintln!(
        "Complete: {count} passages, {total} frames in {:.1}s",
        started.elapsed().as_secs_f64()
    );
    Ok(())
}

#[test]
#[ignore = "requires an available macOS output device and the open weights"]
fn muted_output() -> Result<()> {
    let lost = Arc::new(AtomicBool::new(false));
    let flag = lost.clone();
    let mut output = OutputStreamBuilder::from_default_device()?
        .with_error_callback(move |_| flag.store(true, Ordering::Release))
        .open_stream_or_fallback()?;
    output.log_on_drop(false);
    let req = Request {
        token: 1,
        turn: None,
        voice: 0,
        text: "A gull turned in the light above the stern.".into(),
        speed: 1.25,
        control: Arc::default(),
        events: None,
    };
    let start = Instant::now();
    let (done, wait) = mpsc::channel::<()>();
    let ctrl = req.control.clone();
    let watchdog = thread::spawn(move || {
        if matches!(
            wait.recv_timeout(Duration::from_secs(45)),
            Err(mpsc::RecvTimeoutError::Timeout)
        ) {
            ctrl.lock().unwrap().stop();
        }
    });
    let result = playback(&mut Engine::default(), &req, &lost, || {
        let sink = Sink::connect_new(output.mixer());
        // Set this stream alone to zero before the first sample is enqueued.
        sink.set_volume(0.);
        Ok(sink)
    });
    drop(done);
    watchdog.join().unwrap();
    result?;
    assert!(!lost.load(Ordering::Acquire));
    assert!(start.elapsed() > Duration::from_millis(500));
    let state = req.control.lock().unwrap();
    let sink = state.sink.as_ref().unwrap();
    assert!(sink.empty());
    assert_eq!(sink.volume(), 0.);
    Ok(())
}
