pub mod book;
pub mod epub;
pub mod pdf;
pub mod speech;
pub mod transport;

use std::sync::atomic::{AtomicBool, Ordering};

static CACHE_ONLY: AtomicBool = AtomicBool::new(false);

/// Process-wide preference shared by the document, export, and playback workers.
/// This prevents new model requests, not transfers already in flight.
pub fn set_cache_only(enabled: bool) {
    CACHE_ONLY.store(enabled, Ordering::Release);
}

fn check_download(name: &str) -> anyhow::Result<()> {
    anyhow::ensure!(
        !CACHE_ONLY.load(Ordering::Acquire),
        "Offline mode: {name} is missing or invalid. Allow model downloads and run setup again."
    );
    Ok(())
}
