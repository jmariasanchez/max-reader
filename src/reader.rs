mod audio;
mod browse;
mod jobs;
use crate::library::{Library, Position};
use max_reader::{
    book::{Loader, Page},
    speech::{Event, Speech},
    transport::{Mode, Transport},
};
use rune::{FileDialogOptions, Key, KeyEvent, TextEdit, Tx};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, Instant},
};

pub const TYPES: &[&str] = &["pdf", "epub"];
#[derive(PartialEq, Eq, Clone, Copy)]
pub enum Panel {
    Reading,
    Voices,
    Find,
    Shelf,
    Contents,
    Settings,
    Audiobook,
}

struct Pending {
    phrase: usize,
    autoplay: bool,
}

#[derive(Clone, Copy)]
pub enum Direction {
    Backward,
    Forward,
}

impl Direction {
    fn adjacent(self, page: &Page) -> Option<usize> {
        match self {
            Self::Backward => page.index.checked_sub(1),
            Self::Forward => (page.index + 1 < page.count).then_some(page.index + 1),
        }
    }
}

pub struct Reader {
    pub lib: Library,
    pub page: Arc<Page>,
    pub shelf_query: TextEdit,
    pub forget: Option<PathBuf>,
    pub browse_text: TextEdit,
    pub browse: browse::Browse,
    pub audio: audio::AudioTask,
    pub first_section: TextEdit,
    pub last_section: TextEdit,
    pub previous_place: Option<Position>,
    pub preview: Option<usize>,
    audition: Speech,
    media: Option<crate::media::Media>,
    moving: Option<PathBuf>,
    pub player: Transport,
    pub panel: Panel,
    pub sidebar: bool,
    pub query: TextEdit,
    pub jump: TextEdit,
    pub status: String,
    pub error: String,
    pub dropping: bool,
    pub force_offline: bool,
    timer: Option<(Instant, u64)>,
    remaining: u64,
    store: Option<PathBuf>,
    loader: Loader,
    looking_ahead: bool,
    next_page: Option<Page>,
    pending: Option<Pending>,
    direction: Option<Direction>,
    pause_on_load: bool,
    speech: Speech,
    active: Option<u64>,
    drained: Option<u64>,
    reveal: bool,
}

impl Reader {
    pub fn sample() -> Self {
        let page = Arc::new(Page::sample());
        let mut lib = Library::default();
        lib.remember(&page, 0);
        Self {
            lib,
            player: Transport::new(page.phrases.len(), 0),
            page,
            shelf_query: TextEdit::new(""),
            forget: None,
            browse_text: TextEdit::new(""),
            browse: Default::default(),
            audio: Default::default(),
            first_section: TextEdit::new("1"),
            last_section: TextEdit::new("1"),
            previous_place: None,
            preview: None,
            audition: Speech::new(),
            media: None,
            moving: None,
            panel: Panel::Reading,
            sidebar: true,
            query: TextEdit::new(""),
            jump: TextEdit::new("1"),
            status: String::new(),
            error: String::new(),
            dropping: false,
            force_offline: false,
            timer: None,
            remaining: 0,
            store: None,
            loader: Loader::spawn(),
            looking_ahead: false,
            next_page: None,
            pending: None,
            direction: None,
            pause_on_load: false,
            speech: Speech::new(),
            active: None,
            drained: None,
            reveal: false,
        }
    }

    pub fn startup(file: Option<PathBuf>, force_offline: bool) -> Self {
        let mut s = Self::sample();
        s.media = Some(Default::default());
        match Library::location().and_then(|path| Ok((Library::load(&path)?, path))) {
            Ok((mut lib, path)) => {
                if lib.entry(&None).is_none() {
                    lib.books.extend(s.lib.books);
                }
                s.lib = lib;
                s.store = Some(path);
            }
            Err(e) => s.error = format!("Library unavailable. Changes will not be saved: {e}"),
        }
        s.force_offline = force_offline;
        max_reader::set_cache_only(s.lib.cache_only || force_offline);
        if let Some(path) = file {
            s.open_paths(&[path]);
        } else if let Some(last) = s.lib.books.first()
            && (last.path.is_some() || last.pos != Position::default())
        {
            s.request(last.path.clone(), last.pos, false);
        }
        s
    }

    pub fn save(&mut self) {
        if let Some(p) = &self.store
            && let Err(e) = self.lib.save(p)
        {
            self.error = format!("Cannot save library: {e}");
        }
    }
    fn remember(&mut self) {
        self.lib.remember(&self.page, self.player.index());
        self.save();
    }
    pub fn bookmark(&mut self) {
        if self.busy() || self.page.phrases.is_empty() {
            return;
        }
        self.lib.bookmark(&self.page, self.player.index());
        self.save();
    }
    pub fn forget_book(&mut self, path: &Path) {
        if self.forget.as_deref() != Some(path) {
            return;
        }
        self.forget = None;
        if self.busy() {
            self.stop();
        }
        self.lib.forget(path);
        if self.page.path.as_deref() == Some(path) {
            let pos = self.lib.entry(&None).map(|e| e.pos).unwrap_or_default();
            self.request(None, pos, false);
        }
        self.save();
    }
    pub fn relocate(&mut self, old: PathBuf, path: PathBuf) {
        if old != path && self.lib.entry(&Some(path.clone())).is_some() {
            self.error = "That book is already in your library.".into();
            return;
        }
        if let Some(entry) = self.lib.entry(&Some(old.clone())) {
            self.request(Some(path), entry.pos, false);
            self.moving = Some(old);
        }
    }
    pub fn shelf(&mut self, tx: &mut Tx) {
        self.stop_preview();
        self.browse.cancel();
        self.forget = None;
        self.panel = Panel::Shelf;
        tx.focus("shelf-query", false);
    }
    pub fn close_panel(&mut self) {
        self.stop_preview();
        self.browse.cancel();
        self.forget = None;
        self.panel = Panel::Reading;
        self.reveal = true;
    }
    pub fn open_paths(&mut self, paths: &[PathBuf]) {
        if let [path] = paths {
            let path = Some(path.canonicalize().unwrap_or_else(|_| path.clone()));
            let pos = self.lib.entry(&path).map(|b| b.pos).unwrap_or_default();
            self.request(path, pos, false);
        } else {
            self.error = "Choose one PDF or EPUB at a time.".into();
        }
    }
    pub fn dialog(&mut self, tx: &mut Tx) {
        let options = FileDialogOptions {
            title: "Open book".into(),
            ..Default::default()
        }
        .filter("Books", TYPES);
        tx.open_file(options, |s: &mut Self, result, _| match result {
            Ok(Some(path)) => s.open_paths(&[path]),
            Ok(None) => (),
            Err(e) => s.error = e.to_string(),
        });
    }
    pub fn busy(&self) -> bool {
        self.pending.is_some()
    }
    pub fn playing(&self) -> bool {
        self.player.mode() == Mode::Playing || self.pending.as_ref().is_some_and(|p| p.autoplay)
    }
    fn paused(&self) -> bool {
        self.player.mode() == Mode::Paused || self.pause_on_load
    }
    pub fn request(&mut self, path: Option<PathBuf>, pos: Position, autoplay: bool) {
        self.close_panel();
        let paused = self.paused() && !autoplay && path == self.page.path;
        self.stop();
        self.pause_on_load = paused;
        self.queue(
            path,
            pos.page,
            Pending {
                phrase: pos.phrase,
                autoplay,
            },
        );
    }
    fn queue(&mut self, path: Option<PathBuf>, page: usize, pending: Pending) {
        self.error.clear();
        match self.loader.request(path, page) {
            Ok(()) => {
                self.pending = Some(pending);
                self.status = if self.direction.is_some() {
                    format!("Checking {} {}…", self.page.unit().to_lowercase(), page + 1)
                } else {
                    "Opening book…".into()
                };
            }
            Err(e) => {
                self.stop();
                self.error = e.to_string();
            }
        }
    }
    pub fn turn(&mut self, direction: Direction) {
        self.turn_to(direction, 0);
    }
    fn turn_to(&mut self, direction: Direction, phrase: usize) {
        if self.busy() {
            return;
        }
        let Some(page) = direction.adjacent(&self.page) else {
            return;
        };
        let autoplay = self.playing();
        let paused = self.paused();
        self.close_panel();
        self.stop();
        self.pause_on_load = paused;
        self.direction = Some(direction);
        self.queue(self.page.path.clone(), page, Pending { phrase, autoplay });
    }
    fn play_from(&mut self, page: usize) {
        if page < self.page.count {
            self.direction = Some(Direction::Forward);
            self.queue(
                self.page.path.clone(),
                page,
                Pending {
                    phrase: 0,
                    autoplay: true,
                },
            );
        } else {
            self.boundary(Direction::Forward);
        }
    }
    fn boundary(&mut self, direction: Direction) {
        if self.player.mode() == Mode::Ended {
            self.status = "Finished".into();
            self.lib.remember(&self.page, 0);
            self.lib.books[0].pos = Position::default();
            self.save();
        } else {
            self.status = match direction {
                Direction::Backward => "Start of book",
                Direction::Forward => "End of book",
            }
            .into();
        }
    }
    pub fn go(&mut self, index: usize) {
        if index < self.page.count {
            self.request(
                self.page.path.clone(),
                Position {
                    page: index,
                    phrase: 0,
                },
                self.playing(),
            );
        }
    }
    pub fn submit_jump(&mut self, tx: &mut Tx) {
        if let Ok(n) = self.jump.text.trim().parse::<usize>()
            && (1..=self.page.count).contains(&n)
        {
            self.open_result(Position {
                page: n - 1,
                phrase: 0,
            });
            tx.blur();
        } else {
            self.error = format!("Enter a number between 1 and {}.", self.page.count);
        }
    }
    fn loaded(&mut self, page: Page, pending: Pending) {
        // Exact jumps keep the retry action. A missing OCR engine affects the
        // whole book, so don't attempt to load it again for every page.
        if (page.read_error.is_none() || page.scan_failed)
            && page.phrases.is_empty()
            && let Some(direction) = self.direction
        {
            if let Some(next) = direction.adjacent(&page) {
                self.queue(page.path, next, pending);
                return;
            }
            self.direction = None;
            self.boundary(direction);
            if std::mem::take(&mut self.pause_on_load) && self.player.mode() != Mode::Ended {
                self.player.play();
                self.player.pause();
            }
            return;
        }
        self.direction = None;
        let paused = std::mem::take(&mut self.pause_on_load);
        self.status.clear();
        if let Some(old) = self.moving.take() {
            if let Some(msg) = &page.read_error {
                self.error = msg.clone();
                return;
            }
            if let Some(new) = &page.path
                && let Err(e) = self.lib.relocate(&old, new.clone())
            {
                self.error = e.to_string();
                return;
            }
        }
        if page.path != self.page.path {
            self.previous_place = None;
            self.browse.clear_book();
            self.query = TextEdit::new("");
            self.browse_text = TextEdit::new("");
        }
        self.player.load(page.phrases.len(), pending.phrase);
        self.jump = TextEdit::new((page.index + 1).to_string());
        self.page = Arc::new(page);
        self.reveal = true;
        if self.page.read_error.is_some() {
            return;
        }
        self.remember();
        if pending.autoplay && !self.page.phrases.is_empty() {
            self.toggle();
        } else if paused {
            // Reserve a fresh token, without sending a request to the synthesizer.
            self.player.play();
            self.player.pause();
        }
    }
    fn cancel_audio(&mut self) {
        self.speech.stop();
        self.looking_ahead = false;
        self.next_page = None;
        self.active = None;
        self.drained = None;
        self.status.clear();
    }
    pub fn stop(&mut self) {
        self.stop_preview();
        self.cancel_audio();
        self.pending = None;
        self.direction = None;
        self.pause_on_load = false;
        self.moving = None;
        self.player.stop();
    }
    fn speak(&mut self) {
        if self.player.mode() != Mode::Playing {
            return;
        }
        self.active = Some(self.player.token());
        self.reveal = true;
        // Look ahead only during narration. Opening or searching a digital
        // page must not trigger OCR on a neighboring scan.
        let index = self.player.index();
        if self.page.can_continue(index)
            && self
                .loader
                .request(self.page.path.clone(), self.page.index + 1)
                .is_ok()
        {
            self.looking_ahead = true;
            return;
        }
        self.start_phrase();
    }
    fn start_phrase(&mut self) {
        let (text, turn) = self
            .page
            .speech(self.player.index(), self.next_page.as_ref());
        self.speech.play_with_turn(
            self.player.token(),
            text,
            self.lib.voice,
            self.lib.speed as f32 / 100.,
            turn,
        );
    }
    fn continue_page(&mut self) {
        let Some(page) = self.next_page.take() else {
            return;
        };
        self.player.continue_page(page.phrases.len());
        self.jump = TextEdit::new((page.index + 1).to_string());
        self.page = Arc::new(page);
        self.reveal = true;
        self.remember();
    }
    pub fn toggle(&mut self) {
        self.stop_preview();
        if let Some(p) = &mut self.pending {
            p.autoplay = !p.autoplay;
            self.pause_on_load = !p.autoplay;
            return;
        }
        self.error.clear();
        if self.page.read_error.is_some() && !self.page.scan_failed {
            self.request(
                self.page.path.clone(),
                Position {
                    page: self.page.index,
                    phrase: 0,
                },
                true,
            );
            return;
        }
        if self.page.phrases.is_empty() {
            self.play_from(self.page.index + 1);
            return;
        }
        match self.player.mode() {
            Mode::Playing => {
                self.player.pause();
                self.speech.pause();
            }
            Mode::Paused => {
                self.player.play();
                if let Some(id) = self.drained.take() {
                    self.finished(id);
                } else if self.active == Some(self.player.token()) {
                    self.speech.resume();
                } else {
                    self.speak();
                }
            }
            Mode::Ended if self.page.index > 0 => {
                self.close_panel();
                self.play_from(0);
            }
            _ => {
                self.player.play();
                self.speak();
            }
        }
    }
    pub fn seek(&mut self, index: usize) {
        if self.busy() || self.page.phrases.is_empty() {
            return;
        }
        self.cancel_audio();
        self.player.seek(index);
        self.reveal = true;
        self.remember();
        self.speak();
    }
    pub fn step(&mut self, forward: bool) {
        if self.busy() {
            return;
        }
        let i = self.player.index();
        if forward && i + 1 < self.page.phrases.len() {
            self.seek(i + 1);
        } else if forward {
            self.turn(Direction::Forward);
        } else if i > 0 {
            self.seek(i - 1);
        } else {
            self.turn_to(Direction::Backward, usize::MAX);
        }
    }
    fn finished(&mut self, id: u64) {
        if id != self.player.token() {
            return;
        }
        self.active = None;
        if self.player.mode() == Mode::Paused {
            self.drained = Some(id);
            return;
        }
        self.player.finished(id);
        match self.player.mode() {
            Mode::Ended if let Some(page) = self.next_page.take() => {
                self.direction = Some(Direction::Forward);
                self.loaded(
                    page,
                    Pending {
                        phrase: 0,
                        autoplay: true,
                    },
                );
            }
            Mode::Ended => self.play_from(self.page.index + 1),
            Mode::Playing => {
                self.remember();
                self.speak();
            }
            _ => (),
        }
    }
    pub fn change_speed(&mut self, delta: i16) {
        self.lib.speed = (self.lib.speed as i16 + delta).clamp(50, 250) as u16;
        self.seek(self.player.index());
        self.save();
    }
    pub fn change_voice(&mut self, i: usize) {
        self.stop_preview();
        self.lib.voice = i;
        self.panel = Panel::Reading;
        self.seek(self.player.index());
        self.save();
    }
    pub fn text_size(&mut self, delta: i16) {
        self.lib.size = (self.lib.size as i16 + delta).clamp(15, 31) as u16;
        self.reveal = true;
        self.save();
    }
    pub fn minutes(&self) -> u64 {
        self.remaining
    }
    pub fn sleep(&mut self) {
        let n = match self.timer {
            None => 15,
            Some((_, 15)) => 30,
            Some((_, 30)) => 60,
            _ => 0,
        };
        self.remaining = n;
        self.timer = (n > 0).then(|| (Instant::now() + Duration::from_secs(60 * n), n));
    }
    pub fn find(&mut self, tx: &mut Tx) {
        self.stop_preview();
        self.browse.cancel();
        self.panel = Panel::Find;
        tx.focus("query", false);
    }
    pub fn find_next(&mut self) {
        let query = self
            .query
            .text
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .to_lowercase();
        if query.len() > 512 {
            self.error = "Search for a shorter phrase (up to 512 bytes).".into();
            return;
        }
        if query.is_empty() {
            return;
        }
        self.error.clear();
        let n = self.page.phrases.len();
        if let Some(i) = (1..=n)
            .map(|i| (self.player.index() + i) % n)
            .find(|&i| browse::matching(&self.page.phrases, i, &query).is_some())
        {
            self.keep_place();
            self.seek(i);
        } else {
            self.error = format!("No match in this {}.", self.page.unit().to_lowercase());
        }
    }
    pub fn key(&mut self, ev: &KeyEvent, tx: &mut Tx) -> bool {
        match &ev.key {
            Key::Command('o') => self.dialog(tx),
            Key::Command('l') => self.shelf(tx),
            Key::Command('t') => self.contents(tx),
            Key::Command('e') => self.export_audiobook(tx),
            Key::Command('u') => self.audiobook_options(),
            Key::Command('j') => self.return_to_place(),
            Key::Command('g') if !self.browse.hits.is_empty() => self.show_results(tx),
            Key::Command('b') => self.bookmark(),
            Key::Command('f') => self.find(tx),
            Key::Command('q' | 'w') => tx.quit(),
            Key::Command('[') => self.step(false),
            Key::Command(']') => self.step(true),
            Key::Left | Key::Right
                if self.panel == Panel::Reading
                    && ev.mods.shift
                    && !ev.mods.cmd
                    && !ev.mods.alt
                    && !ev.mods.ctrl =>
            {
                self.turn(if ev.key == Key::Left {
                    Direction::Backward
                } else {
                    Direction::Forward
                });
            }
            Key::Command('+' | '=') => self.text_size(2),
            Key::Command('-') => self.text_size(-2),
            Key::Enter if ev.mods.cmd => self.toggle(),
            Key::Text(t) if t == " " && !ev.is_command_chord() => self.toggle(),
            Key::Escape if self.panel != Panel::Reading => {
                self.close_panel();
                tx.blur();
            }
            Key::Escape => self.stop(),
            _ => return false,
        }
        true
    }
    pub fn tick(&mut self, _time: f64, tx: &mut Tx) -> bool {
        let mut changed = self.audio.poll();
        while let Some(command) = self.media.as_mut().and_then(crate::media::Media::poll) {
            self.media_command(command);
            changed = true;
        }
        changed |= self.preview_updates();
        changed |= self.browse.poll(self.page.count);
        if self.looking_ahead
            && self.player.mode() == Mode::Playing
            && let Some(result) = self.loader.poll()
        {
            self.looking_ahead = false;
            self.next_page = result.ok();
            self.start_phrase();
            changed = true;
        }
        if self.browse.running()
            || (self.audio.running() && !self.audio.needs_download())
            || self.preview.is_some()
        {
            tx.wake_after(Duration::from_millis(70));
        }
        if self.busy()
            && let Some(result) = self.loader.poll()
        {
            let pending = self.pending.take().unwrap();
            match result {
                Ok(page) => self.loaded(page, pending),
                Err(e) => {
                    self.status.clear();
                    self.direction = None;
                    self.pause_on_load = false;
                    self.moving = None;
                    self.error = format!("{e:#}");
                }
            }
            changed = true;
        }
        while let Some(event) = self.speech.poll() {
            match event {
                Event::Status(id, v) if Some(id) == self.active => self.status = v,
                Event::Started(id) if Some(id) == self.active => self.status.clear(),
                Event::PageTurn(id) if Some(id) == self.active => self.continue_page(),
                Event::Finished(id) if Some(id) == self.active => self.finished(id),
                Event::Error(id, e) if Some(id) == self.active => {
                    self.stop();
                    self.error = e;
                }
                _ => continue,
            }
            changed = true;
        }
        if let Some((end, _)) = self.timer {
            let left = end.saturating_duration_since(Instant::now());
            let minutes = left.as_millis().div_ceil(60_000) as u64;
            changed |= self.remaining != minutes;
            self.remaining = minutes;
            if minutes == 0 {
                self.timer = None;
                self.stop();
                self.status = "Sleep timer ended".into();
            } else {
                tx.wake_after(left - Duration::from_secs(60 * (minutes - 1)));
            }
        }
        if self.busy() || self.active.is_some() && self.playing() {
            tx.wake_after(Duration::from_millis(45));
        }
        if self.reveal && matches!(self.panel, Panel::Reading | Panel::Find) {
            if self.player.index() == 0 {
                tx.scroll_to_instant("transcript", 0., 0.);
            } else {
                tx.scroll_center_unless_visible_in_instant(
                    "transcript",
                    format!("line-{}", self.player.index()),
                );
            }
            self.reveal = false;
            changed = true;
        }
        let playing = self.playing();
        let paused = self.paused();
        if let Some(media) = &mut self.media {
            media.update(playing, paused, self.lib.speed as f32 / 100.);
            if paused {
                tx.wake_after(Duration::from_millis(180));
            }
        }
        changed
    }
}

#[cfg(test)]
mod tests;
