use super::{jobs::Job, *};
use max_reader::{
    book::Book,
    speech::{self, VOICES},
};

fn file_title(page: &Page) -> String {
    page.title
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '/' | ':'))
        .take(40)
        .collect()
}

#[derive(Default)]
pub struct AudioTask {
    job: Option<Job<String>>,
    pending_download: Option<Box<dyn FnOnce() -> Job<String> + Send>>,
    pub message: String,
    done: String,
    pub cancelling: bool,
}

impl AudioTask {
    pub fn running(&self) -> bool {
        self.job.is_some() || self.needs_download()
    }
    pub fn needs_download(&self) -> bool {
        self.pending_download.is_some()
    }
    fn export(
        &mut self,
        voice: usize,
        offline: bool,
        start: impl FnOnce() -> Job<String> + Send + 'static,
    ) {
        if voice < 2 && !speech::cached(voice) && !offline {
            // Keep the selected book, range and destination without starting a transfer.
            self.pending_download = Some(Box::new(start));
            self.message = format!("{} · up to 65 MB", VOICES[voice]);
        } else {
            self.job = Some(start());
        }
    }
    pub fn confirm_download(&mut self) {
        if let Some(start) = self.pending_download.take() {
            self.message = "Preparing audio…".into();
            self.job = Some(start());
        }
    }
    pub fn dismiss(&mut self) {
        if self.pending_download.take().is_some() {
            self.message = "Cancelled".into();
        } else if let Some(job) = &self.job {
            self.cancelling = true;
            job.cancel();
            self.message = "Cancelling…".into();
        } else {
            self.message.clear();
        }
    }
    pub fn prepare(&mut self) {
        if self.running() {
            return;
        }
        self.message = "Checking both open voices…".into();
        self.done = "Reuben and Zoey verified for offline listening".into();
        self.job = Some(Job::spawn(|cancel, update| {
            for voice in [0, 1] {
                speech::prepare(voice, cancel, &mut *update)?;
            }
            Ok(())
        }));
    }
    pub fn prepare_scans(&mut self) {
        if self.running() {
            return;
        }
        self.message = "Checking PDF scan models…".into();
        self.done = "PDF scan models verified for offline reading".into();
        self.job = Some(Job::spawn(|cancel, _| {
            if !cancel.load(std::sync::atomic::Ordering::Acquire) {
                max_reader::pdf::prepare_ocr()?;
            }
            anyhow::ensure!(
                !cancel.load(std::sync::atomic::Ordering::Acquire),
                "Cancelled"
            );
            Ok(())
        }));
    }
    pub fn poll(&mut self) -> bool {
        let mut changed = false;
        while let Some(result) = self.job.as_ref().and_then(Job::poll) {
            changed = true;
            match result {
                Ok(Some(text)) => {
                    if !self.cancelling {
                        self.message = text;
                    }
                }
                end => {
                    self.message = match end {
                        Ok(_) => std::mem::take(&mut self.done),
                        Err(_) if self.cancelling => "Cancelled".into(),
                        Err(e) => format!("{e:#}"),
                    };
                    self.job = None;
                    self.cancelling = false;
                }
            }
        }
        changed
    }
}

#[cfg(test)]
#[test]
fn confirm_or_cancel_pending_download_once() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let starts = Arc::new(AtomicUsize::new(0));
    for confirm in [false, true] {
        let counter = starts.clone();
        let mut task = AudioTask {
            pending_download: Some(Box::new(move || {
                counter.fetch_add(1, Ordering::Relaxed);
                Job::spawn(|_, _| Ok(()))
            })),
            ..Default::default()
        };
        assert!(task.running() && task.needs_download());
        assert!(!task.poll());
        if confirm {
            task.confirm_download();
        } else {
            task.dismiss();
            assert_eq!(task.message, "Cancelled");
        }
        task.confirm_download();
        assert!(!task.needs_download());
        assert_eq!(task.running(), confirm);
        assert_eq!(starts.load(Ordering::Relaxed), usize::from(confirm));
    }
}

impl Reader {
    pub(super) fn media_command(&mut self, command: crate::media::Command) {
        use crate::media::Command::*;
        if !self.playing() && !self.paused() {
            return;
        }
        match command {
            Play if !self.playing() => self.toggle(),
            Pause if self.playing() => self.toggle(),
            Toggle => self.toggle(),
            Next => self.step(true),
            Previous => self.step(false),
            _ => (),
        }
    }
    pub fn shutdown(&mut self) {
        self.media = None;
        self.stop();
        self.browse.cancel();
        self.audio.dismiss();
        // Let an in-progress export release its temporary file. A network
        // timeout should never lock the user in the application at quit.
        let deadline = Instant::now() + Duration::from_secs(1);
        while self.audio.running() && Instant::now() < deadline {
            self.audio.poll();
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    pub fn preview_voice(&mut self, i: usize) {
        if self.busy() {
            return;
        }
        if self.preview == Some(i) {
            self.stop_preview();
            return;
        }
        if self.playing() {
            self.toggle();
        }
        self.error.clear();
        self.preview = Some(i);
        self.audition.play(
            i as u64,
            "At night, a second sky appeared in the water between the islands.".into(),
            i,
            self.lib.speed as f32 / 100.,
        );
    }

    pub(super) fn stop_preview(&mut self) {
        if self.preview.take().is_some() {
            self.audition = Speech::new();
            self.status.clear();
        }
    }

    pub(super) fn preview_updates(&mut self) -> bool {
        let mut changed = false;
        while let Some(event) = self.audition.poll() {
            changed = true;
            match event {
                Event::Status(_, message) => self.status = message,
                Event::Started(i) => self.status = format!("Previewing {}", VOICES[i as usize]),
                Event::PageTurn(_) => (),
                Event::Finished(_) => self.stop_preview(),
                Event::Error(_, e) => {
                    self.stop_preview();
                    self.error = e;
                }
            }
        }
        changed
    }
    pub fn audiobook_options(&mut self) {
        if self.busy() {
            return;
        }
        self.close_panel();
        self.panel = Panel::Audiobook;
        self.set_range(1, self.page.count);
    }

    pub fn set_range(&mut self, from: usize, to: usize) {
        self.first_section = TextEdit::new(from.to_string());
        self.last_section = TextEdit::new(to.to_string());
    }

    pub fn audiobook_range(&self) -> Option<(usize, usize)> {
        let from = self.first_section.text.trim().parse::<usize>().ok()?;
        let to = self.last_section.text.trim().parse::<usize>().ok()?;
        speech::valid_range(from, to, self.page.count).then_some((from, to))
    }

    pub fn export_audiobook(&mut self, tx: &mut Tx) {
        self.save_audiobook(tx, 1, self.page.count);
    }

    pub fn audiobook_dialog(&mut self, tx: &mut Tx) {
        if let Some((first, last)) = self.audiobook_range() {
            self.save_audiobook(tx, first, last);
        }
    }

    fn save_audiobook(&mut self, tx: &mut Tx, first: usize, last: usize) {
        if self.busy() || self.audio.running() {
            return;
        }
        let source = self.page.path.clone();
        let voice = self.lib.voice;
        let speed = self.lib.speed as f32 / 100.;
        let mut title = file_title(&self.page);
        if first != 1 || last != self.page.count {
            title.push_str(&format!(" - {first}-{last}"));
        }
        let opts = FileDialogOptions {
            title: "Save audiobook".into(),
            file_name: Some(format!("{title}.m4a")),
            ..Default::default()
        }
        .filter("AAC audio", &["m4a"]);
        tx.save_file(opts, move |s: &mut Self, result, _| {
            let mut path = match result {
                Ok(Some(path)) => path,
                Ok(None) => return,
                Err(e) => {
                    s.error = e.to_string();
                    return;
                }
            };
            if s.audio.running() {
                s.error = "Finish the current audio task first.".into();
                return;
            }
            if path.extension().is_none() {
                path.set_extension("m4a");
            }
            if !path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("m4a"))
            {
                s.error = "Choose a new file ending in .m4a".into();
                return;
            }
            if s.panel == Panel::Audiobook {
                s.close_panel();
            }
            s.audio.message = "Opening book for export…".into();
            s.audio.done = format!("Saved {}", path.display());
            s.audio
                .export(voice, s.force_offline || s.lib.cache_only, move || {
                    Job::spawn(move |cancel, update| {
                        let mut book = match source {
                            Some(path) => Book::open(&path)?,
                            None => Book::Sample,
                        };
                        speech::export_audiobook(
                            &mut book,
                            first..=last,
                            voice,
                            speed,
                            &path,
                            cancel,
                            update,
                        )
                    })
                });
        });
    }

    pub fn export_dialog(&mut self, tx: &mut Tx) {
        if self.busy() || self.audio.running() || self.page.phrases.is_empty() {
            return;
        }
        // Snapshot the requested text and voice, not whichever book is active when the dialog returns.
        let page = self.page.clone();
        let voice = self.lib.voice;
        let speed = self.lib.speed as f32 / 100.;
        let title = file_title(&page);
        let section = format!("{} {}", page.unit(), page.index + 1);
        let opts = FileDialogOptions {
            title: format!("Export {section} with {}", VOICES[voice]),
            file_name: Some(format!("{title} - {section}.wav")),
            ..Default::default()
        }
        .filter("WAV audio", &["wav"]);
        tx.save_file(opts, move |s: &mut Self, answer, _| {
            let mut path = match answer {
                Ok(Some(path)) => path,
                Ok(None) => return,
                Err(e) => {
                    s.error = e.to_string();
                    return;
                }
            };
            if s.audio.running() {
                s.error = "Finish the current audio task first.".into();
                return;
            }
            if path.extension().is_none() {
                path.set_extension("wav");
            }
            if !path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("wav"))
            {
                s.error = "Choose a new file ending in .wav".into();
                return;
            }
            s.audio.message = format!("Preparing {section} for export…");
            s.audio.done = format!("Saved {}", path.display());
            s.audio
                .export(voice, s.force_offline || s.lib.cache_only, move || {
                    Job::spawn(move |cancel, update| {
                        let total = page.phrases.len();
                        speech::export_passages(&page.phrases, voice, speed, &path, cancel, |n| {
                            update(format!("Exporting {section}  ·  {n} / {total} passages"));
                        })
                    })
                });
        });
    }
}
