use anyhow::{Result, ensure};
use std::{ffi::c_void, os::unix::ffi::OsStrExt, path::Path, ptr};

unsafe extern "C" {
    fn reader_aac_create(path: *const u8, len: isize, rate: u32, out: *mut *mut c_void) -> i32;
    fn reader_aac_write(file: *mut c_void, samples: *const f32, frames: u32) -> i32;
    fn ExtAudioFileDispose(file: *mut c_void) -> i32;
}

fn check(status: i32, operation: &str) -> Result<()> {
    ensure!(status == 0, "AAC {operation} failed (OSStatus {status})");
    Ok(())
}

pub(super) struct Writer(*mut c_void);

impl Writer {
    /// The caller must keep this temporary path exclusively owned until finish.
    pub(super) fn create(path: &Path, rate: u32) -> Result<Self> {
        ensure!(rate > 0, "invalid AAC sample rate");
        let metadata = path.symlink_metadata()?;
        ensure!(
            metadata.is_file() && metadata.len() == 0,
            "AAC output must be an empty regular file"
        );
        let bytes = path.as_os_str().as_bytes();
        let mut file = ptr::null_mut();
        // Native code consumes the path synchronously and transfers ownership on success.
        check(
            unsafe { reader_aac_create(bytes.as_ptr(), bytes.len() as isize, rate, &mut file) },
            "creation",
        )?;
        Ok(Self(file))
    }

    pub(super) fn write(&mut self, samples: &[f32]) -> Result<()> {
        // Bound both the frame count and the native UInt32 byte count.
        for chunk in samples.chunks(65536) {
            check(
                unsafe { reader_aac_write(self.0, chunk.as_ptr(), chunk.len() as u32) },
                "write",
            )?;
        }
        Ok(())
    }

    pub(super) fn finish(mut self) -> Result<()> {
        let file = std::mem::replace(&mut self.0, ptr::null_mut());
        check(unsafe { ExtAudioFileDispose(file) }, "finalization")
    }
}

impl Drop for Writer {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { ExtAudioFileDispose(self.0) };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, process::Command};

    #[test]
    fn refuses_nonempty_output() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("existing.m4a");
        fs::write(&path, b"keep")?;
        assert!(Writer::create(&path, 24000).is_err());
        assert_eq!(fs::read(path)?, b"keep");
        Ok(())
    }

    #[test]
    fn streams_mono_aac_and_decodes_tone() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("test tone.m4a");
        let wav = dir.path().join("decoded.wav");
        fs::File::create_new(&path)?;
        let mut writer = Writer::create(&path, 24000)?;
        writer.write(&[])?;
        let tone: Vec<_> = (0..48000)
            .map(|i| 0.5 * (std::f32::consts::TAU * 440.0 * i as f32 / 24000.0).sin())
            .collect();
        for chunk in tone.chunks(733) {
            writer.write(chunk)?;
        }
        writer.finish()?;
        let encoded = fs::read(&path)?;
        assert_eq!(&encoded[4..12], b"ftypM4A ");
        assert!(encoded.windows(4).any(|v| v == b"mp4a"));
        let output = Command::new("/usr/bin/afconvert")
            .args(["-f", "WAVE", "-d", "LEI16"])
            .arg(path)
            .arg(&wav)
            .output()?;
        assert!(output.status.success(), "{output:?}");
        let mut reader = hound::WavReader::open(wav)?;
        assert_eq!(reader.spec().channels, 1);
        assert_eq!(reader.spec().sample_rate, 24000);
        let frames = reader.duration();
        let mut energy = 0.0;
        for sample in reader.samples::<i16>() {
            energy += (f64::from(sample?) / 32768.0).powi(2);
        }
        let rms = (energy / f64::from(frames)).sqrt();
        eprintln!("{} bytes, {frames} frames, RMS {rms}", encoded.len());
        assert!(frames.abs_diff(48000) <= 1024);
        assert!((0.31..0.39).contains(&rms));
        Ok(())
    }
}
