//! One main-thread session. MediaPlayer callbacks never hold Rust pointers.
use std::{ffi::c_void, ptr::NonNull};

unsafe extern "C" {
    fn reader_media_open() -> *mut c_void;
    fn reader_media_rate(session: *mut c_void, rate: f32);
    fn reader_media_poll(session: *mut c_void) -> u8;
    fn reader_media_close(session: *mut c_void);
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Command {
    Play,
    Pause,
    Toggle,
    Next,
    Previous,
}

#[derive(Default)]
pub struct Media {
    session: Option<NonNull<c_void>>,
    rate: Option<f32>,
}

impl Media {
    pub fn update(&mut self, playing: bool, paused: bool, speed: f32) {
        if !playing && !paused {
            self.stop();
            return;
        }
        let rate = if paused {
            0.0
        } else if speed.is_finite() && speed > 0.0 {
            speed
        } else {
            1.0
        };
        if self.rate == Some(rate) {
            return;
        }
        // Attempt once per playback session, even if MediaPlayer is unavailable.
        if self.rate.is_none() && !cfg!(test) {
            self.session = NonNull::new(unsafe { reader_media_open() });
        }
        self.rate = Some(rate);
        if let Some(session) = self.session {
            unsafe { reader_media_rate(session.as_ptr(), rate) };
        }
    }

    pub fn poll(&mut self) -> Option<Command> {
        match unsafe { reader_media_poll(self.session?.as_ptr()) } {
            1 => Some(Command::Play),
            2 => Some(Command::Pause),
            3 => Some(Command::Toggle),
            4 => Some(Command::Next),
            5 => Some(Command::Previous),
            _ => None,
        }
    }

    fn stop(&mut self) {
        self.rate = None;
        if let Some(session) = self.session.take() {
            unsafe { reader_media_close(session.as_ptr()) };
        }
    }
}

impl Drop for Media {
    fn drop(&mut self) {
        self.stop();
    }
}

#[test]
fn inactive_and_test_sessions_are_inert() {
    let mut media = Media::default();
    assert_eq!(media.poll(), None);
    for (playing, paused, rate) in [
        (true, false, Some(1.5)),
        (false, true, Some(0.0)),
        (false, false, None),
    ] {
        media.update(playing, paused, 1.5);
        assert_eq!(media.rate, rate);
        assert!(media.session.is_none());
        assert_eq!(media.poll(), None);
    }
}
