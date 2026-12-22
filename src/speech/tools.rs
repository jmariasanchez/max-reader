use super::{AtomicBool, Engine, Job, Ordering};
use anyhow::{Context, Result, ensure};
use std::{io::BufWriter, path::Path};
use tempfile::NamedTempFile;

/// Verify the pinned files and load the requested speaker without opening audio.
pub fn prepare(voice: usize, cancel: &AtomicBool, mut progress: impl FnMut(String)) -> Result<()> {
    let mut job = Job {
        voice,
        stopped: &|| cancel.load(Ordering::Acquire),
        progress: &mut progress,
    };
    job.check()?;
    Engine::default().session(&mut job)?;
    job.check()
}

/// Write a new mono PCM WAV atomically without opening an audio device.
pub fn export(text: &str, voice: usize, speed: f32, path: &Path) -> Result<()> {
    let mut job = Job {
        voice,
        stopped: &|| false,
        progress: &mut |s| eprintln!("{s}"),
    };
    write_wav(&mut job, [text], speed, path, |_| {})
}

/// Stream bounded passages into one new WAV. Progress counts completed passages.
pub fn export_passages(
    passages: &[String],
    voice: usize,
    speed: f32,
    path: &Path,
    cancel: &AtomicBool,
    progress: impl FnMut(usize),
) -> Result<()> {
    let mut job = Job {
        voice,
        stopped: &|| cancel.load(Ordering::Acquire),
        progress: &mut |_| {},
    };
    write_wav(
        &mut job,
        passages.iter().map(String::as_str),
        speed,
        path,
        progress,
    )
}

fn check_size(written: u32, additional: usize) -> Result<()> {
    // RIFF size excludes the first eight bytes of the 44-byte mono PCM header.
    const MAX_SAMPLES: usize = (u32::MAX as usize - 36) / 2;
    ensure!(
        additional <= MAX_SAMPLES.saturating_sub(written as usize),
        "Section exceeds the WAV RIFF size limit"
    );
    Ok(())
}

fn write_wav<'a>(
    job: &mut Job<'_>,
    passages: impl IntoIterator<Item = &'a str>,
    speed: f32,
    path: &Path,
    mut progress: impl FnMut(usize),
) -> Result<()> {
    job.check()?;
    ensure!(!path.try_exists()?, "Output already exists");
    let tmp = NamedTempFile::new_in(path.parent().context("Invalid output path")?)?;
    let mut engine = Engine::default();
    let mut wav = None;
    for (i, text) in passages.into_iter().enumerate() {
        engine.render_text(job, text, speed, |rate, data| {
            if wav.is_none() {
                wav = Some(hound::WavWriter::new(
                    BufWriter::new(tmp.reopen()?),
                    hound::WavSpec {
                        channels: 1,
                        sample_rate: rate,
                        bits_per_sample: 16,
                        sample_format: hound::SampleFormat::Int,
                    },
                )?);
            }
            let out = wav.as_mut().unwrap();
            check_size(out.len(), data.len())?;
            for sample in data {
                out.write_sample((sample.clamp(-1., 1.) * 32767.) as i16)?;
            }
            Ok(())
        })?;
        progress(i + 1);
        job.check()?;
    }
    wav.context("Empty WAV")?.finalize()?;
    job.check()?;
    publish(tmp.into_temp_path(), path)
}

pub(super) fn publish(tmp: tempfile::TempPath, path: &Path) -> Result<()> {
    // PathPersistError owns the temporary file. Discard it before returning
    // even if the caller keeps the error around to display in the reader.
    tmp.persist_noclobber(path)
        .map_err(std::io::Error::from)
        .with_context(|| format!("Cannot save {}", path.display()))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::speech::{VOICES, cached};

    #[test]
    fn offline_preflight() {
        assert!(!cached(VOICES.len()));
        let cancel = AtomicBool::new(false);
        assert!(prepare(usize::MAX, &cancel, |_| panic!()).is_err());
        let err = prepare(0, &cancel, |_| cancel.store(true, Ordering::Release)).unwrap_err();
        assert_eq!(err.to_string(), "Speech cancelled");
        assert!(check_size(2_147_483_628, 1).is_ok());
        assert!(check_size(2_147_483_628, 2).is_err());
    }

    #[test]
    #[ignore = "requires cached or downloadable Phonon weights, run in release mode"]
    fn real_section_export() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("section.wav");
        let cancel = AtomicBool::new(false);
        prepare(0, &cancel, |_| {})?;
        assert!(cached(0));
        let texts = [
            "A bright morning.".into(),
            "The sun rose over the mountains.".into(),
        ];
        let err = export_passages(&texts, 0, 1., &path, &cancel, |n| {
            assert_eq!(n, 1);
            cancel.store(true, Ordering::Release);
        })
        .unwrap_err();
        assert_eq!(err.to_string(), "Speech cancelled");
        assert_eq!(dir.path().read_dir()?.count(), 0);
        cancel.store(false, Ordering::Release);
        let mut counts = vec![];
        export_passages(&texts, 0, 1., &path, &cancel, |n| counts.push(n))?;
        assert_eq!(counts, [1, 2]);
        let wav = hound::WavReader::open(&path)?;
        assert_eq!(wav.spec().sample_rate, 24000);
        assert!(wav.duration() > 24000);
        let bytes = std::fs::read(&path)?;
        assert!(export_passages(&texts, 0, 1., &path, &cancel, |_| panic!()).is_err());
        assert_eq!(std::fs::read(&path)?, bytes);
        Ok(())
    }
}
