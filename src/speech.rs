//! Local English speech. One worker retains the model and primed speaker sessions.
mod aac;
mod assets;
mod audiobook;
pub use audiobook::{export_audiobook, valid_range};
mod tools;
pub use assets::cached;
pub use tools::{export, export_passages, prepare};
#[cfg(test)]
mod endurance;
use anyhow::{Context, Result, ensure};
use libsonic::SonicStream;
use ptts::{
    checkpoint::read_config,
    preprocess::Lang,
    synth::{Quant, Session, SpeechOptions, Synth},
};
use rodio::{OutputStreamBuilder, Sink, buffer::SamplesBuffer};
use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, Sender},
    },
    thread,
    time::Duration,
};

pub const VOICES: &[&str] = &[
    "Reuben (UK)",
    "Zoey (US)",
    "Tilly",
    "Reuben",
    "Sterling",
    "Russell",
    "Toby",
    "Harper",
    "Marlowe",
    "Brooklyn",
    "Freya",
];
const OPEN_VOICES: usize = 2;
// Some local configs register only the table values, without the catalog aliases.
const TABLE_IDS: [&str; VOICES.len() - OPEN_VOICES] = [
    "4rdlkbxRv4m3UQTW",
    "CF0NgaMwHMMrHZn0",
    "6MFfc37kq0sBjBjy",
    "_6Aslh2DxfmnRLmP",
    "dME3IWyZBvmh1n1q",
    "4SZHfMpw-p46Ywgs",
    "Bla6SbVMczYnOhfK",
    "D6COLz20Hw7uh3UK",
    "GgfEkEJtxZR7gnpy",
];

/// Cheap UI hint only. The worker verifies the checkpoint before inference.
pub fn available(voice: usize) -> bool {
    voice < OPEN_VOICES || (voice < VOICES.len() && assets::local_dir().is_some())
}

pub fn model_name(voice: usize) -> &'static str {
    if voice < OPEN_VOICES {
        "Phonon 31M"
    } else if voice < VOICES.len() {
        "Phonon 4.5M"
    } else {
        "Unknown model"
    }
}

#[derive(Debug)]
pub enum Event {
    Status(u64, String),
    Started(u64),
    PageTurn(u64),
    Finished(u64),
    Error(u64, String),
}

#[derive(Default)]
struct Control {
    stopped: bool,
    paused: bool,
    sink: Option<Arc<Sink>>,
}
impl Control {
    fn pause(&mut self, paused: bool) {
        self.paused = paused;
        if let Some(sink) = &self.sink {
            if paused { sink.pause() } else { sink.play() }
        }
    }
    fn attach(&mut self, sink: Arc<Sink>) -> Result<()> {
        ensure!(!self.stopped, "Speech cancelled");
        if self.paused {
            sink.pause()
        }
        self.sink = Some(sink);
        Ok(())
    }
    fn stop(&mut self) {
        self.stopped = true;
        if let Some(sink) = self.sink.take() {
            sink.stop()
        }
    }
}
struct Request {
    token: u64,
    text: String,
    turn: Option<f64>,
    voice: usize,
    speed: f32,
    control: Arc<Mutex<Control>>,
    events: Option<Sender<Event>>,
}
impl Request {
    fn check(&self) -> Result<()> {
        ensure!(!self.control.lock().unwrap().stopped, "Speech cancelled");
        Ok(())
    }
    fn emit(&self, event: Event) {
        if let Some(tx) = &self.events {
            let _ = tx.send(event);
        }
    }
    fn status(&self, s: String) {
        if self.events.is_none() {
            eprintln!("{s}")
        } else {
            self.emit(Event::Status(self.token, s))
        }
    }
}

// Playback and offline operations share cancellation and progress checkpoints.
struct Job<'a> {
    voice: usize,
    stopped: &'a dyn Fn() -> bool,
    progress: &'a mut dyn FnMut(String),
}
impl Job<'_> {
    fn check(&self) -> Result<()> {
        ensure!(!(self.stopped)(), "Speech cancelled");
        Ok(())
    }
    fn status(&mut self, message: String) -> Result<()> {
        (self.progress)(message);
        self.check()
    }
}

#[derive(Default)]
struct Engine {
    synth: [Option<Synth>; 2],
    sessions: [Option<Session>; VOICES.len()],
}
impl Engine {
    fn session(&mut self, req: &mut Job<'_>) -> Result<&Session> {
        let name = *VOICES.get(req.voice).context("Unknown voice")?;
        let slot = &mut self.sessions[req.voice];
        if slot.is_none() {
            let local = req.voice >= OPEN_VOICES;
            let model = &mut self.synth[usize::from(local)];
            if model.is_none() {
                let [config, tokenizer, weights] = if local {
                    assets::local(req)?
                } else {
                    assets::model(req)?
                };
                req.check()?;
                req.status(format!("Loading {}", model_name(req.voice)))?;
                let config = read_config(config)?;
                ensure!(
                    config.closed_voices() == local,
                    "Unexpected speaker configuration for {}",
                    model_name(req.voice)
                );
                *model = Some(
                    Synth::builder(config, weights, Lang::En)
                        .quant(Quant::Q80)
                        .tokenizer_file(tokenizer)
                        .build()?,
                );
            }
            req.check()?;
            let synth = model.as_mut().unwrap();
            let speaker = if local {
                let id = format!("{}.ba7a5a45@300", TABLE_IDS[req.voice - OPEN_VOICES]);
                synth
                    .voices()
                    .into_iter()
                    .find(|v| v.eq_ignore_ascii_case(name) || v == &id)
                    .with_context(|| format!("Missing built-in voice {name}"))?
            } else {
                synth.add_voice_file(name, &assets::voice(req)?)?;
                name.to_owned()
            };
            *slot = Some(synth.session_default(&SpeechOptions::default().voice(speaker))?);
        }
        Ok(slot.as_ref().unwrap())
    }

    fn render(
        &mut self,
        req: &Request,
        write: impl FnMut(u32, Vec<f32>) -> Result<()>,
    ) -> Result<()> {
        let mut job = Job {
            voice: req.voice,
            stopped: &|| req.control.lock().unwrap().stopped,
            progress: &mut |s| req.status(s),
        };
        self.render_text(&mut job, &req.text, req.speed, write)
    }

    fn render_text(
        &mut self,
        req: &mut Job<'_>,
        text: &str,
        speed: f32,
        mut write: impl FnMut(u32, Vec<f32>) -> Result<()>,
    ) -> Result<()> {
        req.check()?;
        ensure!(!text.trim().is_empty(), "No text to read");
        ensure!((0.25..=4.).contains(&speed), "Invalid speed");
        let session = self.session(req)?;
        req.check()?;
        req.status(format!("Preparing {}", VOICES[req.voice]))?;
        let stream = session.stream(text)?;
        let rate = stream.sample_rate();
        let mut tempo = if speed != 1. {
            let mut sonic = SonicStream::new(rate, 1)?;
            sonic.set_speed(speed);
            Some(sonic)
        } else {
            None
        };
        let mut any = false;
        for chunk in stream.map(Some).chain([None]) {
            req.check()?;
            let pcm = chunk.transpose()?;
            let data = if let Some(sonic) = &mut tempo {
                if let Some(samples) = pcm {
                    sonic.write_f32(&samples)
                } else {
                    sonic.flush()
                }
                sonic.read_f32(sonic.available_frames())
            } else {
                pcm.unwrap_or_default()
            };
            if !data.is_empty() {
                write(rate, data)?;
                any = true;
            }
        }
        ensure!(any, "No speech generated");
        Ok(())
    }
}

struct Active {
    control: Arc<Mutex<Control>>,
    events: Receiver<Event>,
    token: u64,
}
#[derive(Default)]
pub struct Speech {
    worker: Option<Sender<Request>>,
    active: Option<Active>,
}
impl Speech {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn play(&mut self, token: u64, text: String, voice: usize, speed: f32) {
        self.play_with_turn(token, text, voice, speed, None);
    }
    pub fn play_with_turn(
        &mut self,
        token: u64,
        text: String,
        voice: usize,
        speed: f32,
        turn: Option<f64>,
    ) {
        self.stop();
        // Dropping the old receiver suppresses late replies even if a token is reused.
        let (tx, events) = mpsc::channel();
        let control = Arc::default();
        self.active = Some(Active {
            control: Arc::clone(&control),
            events,
            token,
        });
        let req = Request {
            token,
            text,
            turn,
            voice,
            speed,
            control,
            events: Some(tx),
        };
        let worker = self.worker.get_or_insert_with(|| {
            let (tx, rx) = mpsc::channel();
            thread::spawn(move || worker(rx));
            tx
        });
        if worker.send(req).is_err() {
            self.worker = None;
        }
    }
    pub fn pause(&mut self) {
        if let Some(a) = &self.active {
            a.control.lock().unwrap().pause(true)
        }
    }
    pub fn resume(&mut self) {
        if let Some(a) = &self.active {
            a.control.lock().unwrap().pause(false)
        }
    }
    pub fn stop(&mut self) {
        if let Some(a) = self.active.take() {
            a.control.lock().unwrap().stop()
        }
    }
    pub fn poll(&mut self) -> Option<Event> {
        let a = self.active.as_ref()?;
        let event = match a.events.try_recv() {
            Ok(event) => event,
            Err(mpsc::TryRecvError::Empty) => return None,
            Err(mpsc::TryRecvError::Disconnected) => {
                self.worker = None;
                Event::Error(a.token, "Speech worker stopped unexpectedly".into())
            }
        };
        if matches!(event, Event::Error(..) | Event::Finished(_)) {
            self.stop()
        }
        Some(event)
    }
}
impl Drop for Speech {
    fn drop(&mut self) {
        self.stop()
    }
}

fn worker(rx: Receiver<Request>) {
    let mut engine = Engine::default();
    let mut output = None;
    let mut lost = Arc::new(AtomicBool::new(false));
    loop {
        // Keep CoreAudio warm between phrases, but release it after a stop.
        let req = if output.is_some() {
            match rx.recv_timeout(Duration::from_secs(3)) {
                Ok(req) => req,
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    output = None;
                    continue;
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => return,
            }
        } else {
            let Ok(req) = rx.recv() else { return };
            req
        };
        if req.check().is_err() {
            continue;
        }
        if output.is_none() || lost.load(Ordering::Acquire) {
            output = None;
            lost = Arc::new(AtomicBool::new(false));
        }
        let result = playback(&mut engine, &req, &lost, || {
            if output.is_none() {
                let flag = lost.clone();
                let mut device = OutputStreamBuilder::from_default_device()?
                    .with_error_callback(move |_| flag.store(true, Ordering::Release))
                    .open_stream_or_fallback()
                    .context("Cannot open default audio output")?;
                device.log_on_drop(false);
                output = Some(device);
            }
            Ok(Sink::connect_new(output.as_ref().unwrap().mixer()))
        });
        match result {
            Ok(()) => req.emit(Event::Finished(req.token)),
            Err(error) => {
                req.control.lock().unwrap().stop();
                req.emit(Event::Error(req.token, format!("{error:#}")));
            }
        }
    }
}
fn playback(
    engine: &mut Engine,
    req: &Request,
    lost: &AtomicBool,
    open: impl FnOnce() -> Result<Sink>,
) -> Result<()> {
    let check = || {
        ensure!(
            !lost.load(Ordering::Acquire),
            "Audio output disconnected. Select a device and press Play again."
        );
        req.check()
    };
    let mut open = Some(open);
    let mut sink: Option<Arc<Sink>> = None;
    let mut enqueue = |rate, data: Vec<f32>| {
        check()?;
        if let Some(open) = open.take() {
            let player = Arc::new(open()?);
            req.control.lock().unwrap().attach(player.clone())?;
            sink = Some(player);
            req.emit(Event::Started(req.token));
        }
        let player = sink.as_ref().unwrap();
        while player.len() >= 8 {
            check()?;
            thread::sleep(Duration::from_millis(10))
        }
        // Serialize enqueue with stop: appending to a stopped Rodio sink restarts it.
        let control = req.control.lock().unwrap();
        ensure!(!control.stopped, "Speech cancelled");
        player.append(SamplesBuffer::new(1, rate, data));
        Ok(())
    };
    // Only a joined pair needs its duration up front. The voice supplies no
    // word timings, so map the text fraction onto the speed-adjusted PCM.
    if let Some(fraction) = req.turn {
        let mut pcm = Vec::new();
        let mut rate = 0;
        engine.render(req, |hz, chunk| {
            check()?;
            rate = hz;
            pcm.extend(chunk);
            Ok(())
        })?;
        let turn = Duration::from_secs_f64(pcm.len() as f64 / f64::from(rate) * fraction);
        enqueue(rate, pcm)?;
        let player = sink.as_ref().unwrap();
        while !player.empty() && player.get_pos() < turn {
            check()?;
            thread::sleep(Duration::from_millis(10));
        }
        req.emit(Event::PageTurn(req.token));
    } else {
        engine.render(req, enqueue)?;
    }
    while !sink.as_ref().unwrap().empty() {
        check()?;
        thread::sleep(Duration::from_millis(10))
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_selection_and_availability() {
        assert_eq!(&VOICES[..2], &["Reuben (UK)", "Zoey (US)"]);
        for id in 0..2 {
            assert!(available(id));
            assert_eq!(model_name(id), "Phonon 31M");
        }
        for id in 2..11 {
            assert_eq!(available(id), assets::local_dir().is_some());
            assert_eq!(model_name(id), "Phonon 4.5M");
        }
        assert!(!available(11));
        assert!(!available(usize::MAX));
    }

    #[test]
    fn english_normalization_handles_currency_but_preserves_small_integers() {
        let policy = ptts::preprocess::Normalize::for_lang(Lang::En);
        assert_eq!(policy.apply("Chapter 42"), "Chapter 42");
        assert_eq!(policy.apply("$42.50"), "42 dollars and 50 cents");
    }

    #[test]
    #[ignore = "requires cached or downloadable Phonon weights, run in release mode"]
    fn real_numeric_passage() -> Result<()> {
        let text = "On a fine afternoon in June, our group walked 42 miles to the old mill, where a local guide told us the story of the town and showed us 17 maps from the early years of the railway.";
        assert_eq!(text.len(), 180);
        let mut engine = Engine::default();
        for voice in 0..OPEN_VOICES {
            let req = Request {
                token: 0,
                text: text.into(),
                turn: None,
                voice,
                speed: 1.,
                control: Arc::default(),
                events: None,
            };
            let mut count = 0;
            engine.render(&req, |rate, data| {
                assert_eq!(rate, 24000);
                assert!(data.iter().all(|s| s.is_finite()));
                count += data.len();
                Ok(())
            })?;
            eprintln!("180-byte passage, voice {voice}: {count} samples");
            assert!(count > 5 * 24000);
        }
        Ok(())
    }

    #[test]
    fn pause_before_device_and_cancel_before_attach() {
        let mut control = Control::default();
        control.pause(true);
        let (sink, _queue) = Sink::new();
        let sink = Arc::new(sink);
        control.attach(sink.clone()).unwrap();
        assert!(sink.is_paused());
        control.pause(false);
        assert!(!sink.is_paused());
        control.stop();
        assert!(control.attach(sink).is_err());
    }

    #[test]
    fn replacement_and_stop_discard_late_events_even_with_same_token() {
        let (worker, rx) = mpsc::channel();
        let mut speech = Speech {
            worker: Some(worker),
            active: None,
        };
        speech.play(17, "first".into(), 0, 1.);
        let first = rx.recv().unwrap();
        first.emit(Event::Started(17));
        speech.play(17, "next".into(), 1, 1.);
        let next = rx.recv().unwrap();
        assert!(first.check().is_err());
        first.emit(Event::Finished(17));
        assert!(speech.poll().is_none());
        next.emit(Event::Started(17));
        assert!(matches!(speech.poll(), Some(Event::Started(17))));
        speech.stop();
        next.emit(Event::Finished(17));
        assert!(speech.poll().is_none());
        assert!(next.check().is_err());
    }

    #[test]
    fn invalid_input_does_not_publish_or_replace_wav() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("voice.wav");
        assert!(export("", 0, 1., &path).is_err());
        assert!(export("test", 0, f32::NAN, &path).is_err());
        assert!(export("test", VOICES.len(), 1., &path).is_err());
        assert!(!path.exists());
        std::fs::write(&path, "original")?;
        assert!(export("test", 0, 1., &path).is_err());
        assert_eq!(std::fs::read_to_string(path)?, "original");
        Ok(())
    }

    #[test]
    #[ignore = "requires cached or downloadable Phonon weights, run in release mode"]
    fn real_speaker_wavs() -> Result<()> {
        let dir = tempfile::tempdir()?;
        for (id, name) in VOICES[..OPEN_VOICES].iter().enumerate() {
            let path = dir.path().join(format!("{id}.wav"));
            export(
                "The moon rose above the quiet hills.",
                id,
                if id == 0 { 1. } else { 1.25 },
                &path,
            )?;
            let mut wav = hound::WavReader::open(path)?;
            assert_eq!(wav.spec().sample_rate, 24000);
            assert_eq!(wav.spec().channels, 1);
            let pcm = wav.samples::<i16>().collect::<hound::Result<Vec<_>>>()?;
            let rms =
                (pcm.iter().map(|&v| f64::from(v).powi(2)).sum::<f64>() / pcm.len() as f64).sqrt();
            eprintln!("{name}: {} samples, RMS {rms:.1}", pcm.len());
            assert!(pcm.len() > 12000 && rms > 100.);
        }
        Ok(())
    }

    #[test]
    #[ignore = "requires cached or downloadable Phonon weights, run in release mode"]
    fn interrupted_session_can_switch_speaker_and_resume() -> Result<()> {
        let mut engine = Engine::default();
        for voice in [0, 1, 0] {
            let req = Request {
                token: 0,
                text: "Can we start again?".into(),
                turn: None,
                voice,
                speed: 1.,
                control: Arc::default(),
                events: None,
            };
            let mut received = false;
            let result = engine.render(&req, |_, _| {
                received = true;
                req.control.lock().unwrap().stop();
                Ok(())
            });
            assert!(received);
            assert_eq!(result.unwrap_err().to_string(), "Speech cancelled");
        }
        Ok(())
    }
}
