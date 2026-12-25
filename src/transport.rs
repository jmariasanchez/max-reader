//! One page of phrases. The caller tags synthesis and playback with `token()`.
//! Only a matching completion while playing is consumed. If audio drains during
//! pause, retain that completion until resume. A paused seek reserves a new
//! token, so the caller must regenerate rather than resume the old audio.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    Idle,
    Playing,
    Paused,
    Ended,
}

#[derive(Debug)]
pub struct Transport {
    len: usize,
    index: usize,
    mode: Mode,
    token: u64,
}

impl Transport {
    pub fn new(len: usize, index: usize) -> Self {
        Self {
            len,
            index: index.min(len.saturating_sub(1)),
            mode: Mode::Idle,
            token: 0,
        }
    }

    pub fn index(&self) -> usize {
        self.index
    }
    pub fn mode(&self) -> Mode {
        self.mode
    }
    pub fn token(&self) -> u64 {
        self.token
    }

    fn invalidate(&mut self) {
        self.token = self
            .token
            .checked_add(1)
            .expect("transport generation exhausted");
    }

    pub fn play(&mut self) {
        if self.len == 0 || self.mode == Mode::Playing {
            return;
        }
        if self.mode != Mode::Paused {
            self.invalidate();
        }
        if self.mode == Mode::Ended {
            self.index = 0;
        }
        self.mode = Mode::Playing;
    }

    pub fn pause(&mut self) {
        if self.mode == Mode::Playing {
            self.mode = Mode::Paused;
        }
    }

    pub fn stop(&mut self) {
        self.invalidate();
        self.mode = Mode::Idle;
    }

    pub fn seek(&mut self, index: usize) {
        self.invalidate();
        self.index = index.min(self.len.saturating_sub(1));
        if self.mode == Mode::Ended {
            self.mode = Mode::Idle;
        }
    }

    pub fn load(&mut self, len: usize, index: usize) {
        self.stop();
        self.len = len;
        self.index = index.min(len.saturating_sub(1));
    }

    /// The same speech request is now playing the first passage of this page.
    pub fn continue_page(&mut self, len: usize) {
        debug_assert!(len > 0 && matches!(self.mode, Mode::Playing | Mode::Paused));
        self.len = len;
        self.index = 0;
    }

    pub fn finished(&mut self, token: u64) {
        if self.mode != Mode::Playing || token != self.token {
            return;
        }
        self.invalidate();
        if self.index + 1 == self.len {
            self.mode = Mode::Ended;
        } else {
            self.index += 1;
        }
    }
}
