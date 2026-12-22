//! Pinned Gradium assets. Never send book text to the model host.
use super::Job;
use anyhow::{Context, Result, ensure};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    time::Duration,
};
use tempfile::NamedTempFile;

const MODEL: &str = "gradium/phonon-31m-en";
const REVISION: &str = "0a1604157a6c659480e779361a61f809451d0d49";
const CATALOG: &str = "gradium/phonon-voices";
const VOICE_REV: &str = "48cc4f312168a83651a71485b58640f09ad4bc36";

struct Asset {
    name: &'static str,
    bytes: u64,
    sha256: &'static str,
}
const CONFIG: Asset = Asset {
    name: "config.json",
    bytes: 4634,
    sha256: "b5d0f88353638370d94035b7d73d7d6577c0554d78f8d7ecfd40490aae39ae85",
};
const TOKENIZER: Asset = Asset {
    name: "tokenizer.json",
    bytes: 277967,
    sha256: "691a00068fa7b989f2f3e5ae5daa2d1a5bb319f2d5360deafcfb19a8bb6e7936",
};
// The default embedding is identical to catalog Reuben (CF0NgaMwHMMrHZn0).
const REUBEN: Asset = Asset {
    name: "default-voice.safetensors",
    bytes: 256136,
    sha256: "dc537478eaadc1a5257fcda2e3501ab81e14c111a5d95a5838f350db2afd0f1a",
};
const WEIGHTS: Asset = Asset {
    name: "model.q8.gguf",
    bytes: 64512352,
    sha256: "a7d9aad2cd6dc66473f24a08bc6d2939030ef4d751ef82349361fbef3272dbae",
};
const ZOEY: Asset = Asset {
    name: "voices/NbpkqMVS3CJeq2j8.safetensors",
    bytes: 256136,
    sha256: "97c7f8c253413574406ab80dd23f49c3ebb2517163b00a9bf86b9c4cf43e7e23",
};

const APPS: [&str; 2] = ["max-reader", "vox"];

fn speaker(voice: usize) -> Option<(&'static Asset, &'static str, &'static str)> {
    match voice {
        0 => Some((&REUBEN, MODEL, REVISION)),
        1 => Some((&ZOEY, CATALOG, VOICE_REV)),
        _ => None,
    }
}

/// Size-only hint for the UI. Use prepare to verify the actual contents.
pub fn cached(voice: usize) -> bool {
    let Some((asset, repo, rev)) = speaker(voice) else {
        return super::available(voice);
    };
    let Some(cache) = dirs::cache_dir() else {
        return false;
    };
    let present = |asset: &Asset, repo: &str, rev: &str| {
        APPS.iter().any(|app| {
            fs::metadata(cache.join(app).join(repo).join(rev).join(asset.name))
                .is_ok_and(|m| m.is_file() && m.len() == asset.bytes)
        })
    };
    present(asset, repo, rev)
        && [&CONFIG, &TOKENIZER, &WEIGHTS]
            .into_iter()
            .all(|a| present(a, MODEL, REVISION))
}

impl Asset {
    fn valid(&self, path: &Path, req: &Job<'_>) -> Result<bool> {
        let Ok(mut file) = File::open(path) else {
            return Ok(false);
        };
        if file.metadata()?.len() != self.bytes {
            return Ok(false);
        }
        let mut hash = Sha256::new();
        let mut buf = [0; 65536];
        loop {
            req.check()?;
            let n = file.read(&mut buf)?;
            if n == 0 {
                break;
            }
            hash.update(&buf[..n]);
        }
        Ok(format!("{:x}", hash.finalize()) == self.sha256)
    }

    fn get(&self, repo: &str, rev: &str, req: &mut Job<'_>) -> Result<PathBuf> {
        let cache = dirs::cache_dir().context("Cannot locate voice cache")?;
        let relative = Path::new(repo).join(rev).join(self.name);
        for app in APPS {
            let file = cache.join(app).join(&relative);
            if self.valid(&file, req)? {
                return Ok(file);
            }
        }
        crate::check_download(self.name)?;
        let path = cache.join("max-reader").join(relative);
        let dir = path.parent().unwrap();
        fs::create_dir_all(dir)?;
        let mut tmp = NamedTempFile::new_in(dir)?;
        req.check()?;
        let label = format!(
            "Downloading {} ({:.2} MB)",
            if self.name.ends_with(".safetensors") {
                super::VOICES[req.voice]
            } else {
                self.name
            },
            self.bytes as f64 / 1e6
        );
        req.status(format!("{label} 0%"))?;
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .https_only(true)
            .timeout_connect(Some(Duration::from_secs(10)))
            .timeout_recv_response(Some(Duration::from_secs(15)))
            .timeout_per_read(Some(Duration::from_secs(10)))
            .timeout_global(Some(Duration::from_secs(600)))
            .build()
            .into();
        let url = format!("https://huggingface.co/{repo}/resolve/{rev}/{}", self.name);
        let mut input = agent
            .get(url)
            .call()
            .with_context(|| format!("Cannot download {} from Hugging Face", self.name))?
            .into_body()
            .into_reader();
        let mut buf = [0; 65536];
        let mut total = 0;
        loop {
            req.check()?;
            let n = input.read(&mut buf)?;
            if n == 0 {
                break;
            }
            let prev = total * 100 / self.bytes;
            total += n as u64;
            ensure!(total <= self.bytes, "Oversized {}", self.name);
            tmp.write_all(&buf[..n])?;
            let pct = total * 100 / self.bytes;
            if pct > prev {
                req.status(format!("{label} {pct}%"))?;
            }
        }
        ensure!(
            self.valid(tmp.path(), req)?,
            "Size or SHA-256 mismatch for {}",
            self.name
        );
        tmp.persist(&path)?;
        Ok(path)
    }
}

pub(super) fn model(req: &mut Job<'_>) -> Result<[PathBuf; 3]> {
    req.status("Checking Phonon 31M model files".into())?;
    Ok([
        CONFIG.get(MODEL, REVISION, req)?,
        TOKENIZER.get(MODEL, REVISION, req)?,
        WEIGHTS.get(MODEL, REVISION, req)?,
    ])
}

pub(super) fn voice(req: &mut Job<'_>) -> Result<PathBuf> {
    let (asset, repo, rev) = speaker(req.voice).context("Invalid voice")?;
    asset.get(repo, rev, req)
}

// Gated CC BY-NC 4.0 gradium/phonon-4.5m-en-9voices, revision
// 36894c6cb669fb9ee6cd6c733a019f0263dd7962. Never download or repair these files.
const LOCAL_WEIGHTS: Asset = Asset {
    name: "model.q8.gguf",
    bytes: 11505152,
    sha256: "655374cc3af17bd2f1e1e49960ae68900ed7dc146114ca2674ca84b1f6ee505c",
};

pub(super) fn local_dir() -> Option<PathBuf> {
    let dir = ["MAX_READER_MODEL_DIR", "VOX_MODEL_DIR"]
        .into_iter()
        .filter_map(std::env::var_os)
        .find(|s| !s.is_empty())
        .map(PathBuf::from)?;
    [
        (CONFIG.name, 2723),
        (TOKENIZER.name, TOKENIZER.bytes),
        (LOCAL_WEIGHTS.name, LOCAL_WEIGHTS.bytes),
    ]
    .into_iter()
    .all(|(name, size)| fs::metadata(dir.join(name)).is_ok_and(|m| m.is_file() && m.len() == size))
    .then_some(dir)
}

pub(super) fn local(req: &mut Job<'_>) -> Result<[PathBuf; 3]> {
    let dir=local_dir().context("Set MAX_READER_MODEL_DIR to a complete Phonon 4.5M nine-voice folder (CC BY-NC 4.0, noncommercial only)")?;
    req.status("Checking local Phonon 4.5M files".into())?;
    for asset in [&TOKENIZER, &LOCAL_WEIGHTS] {
        ensure!(
            asset.valid(&dir.join(asset.name), req)?,
            "Wrong SHA-256 for local {}",
            asset.name
        );
    }
    Ok([
        dir.join(CONFIG.name),
        dir.join(TOKENIZER.name),
        dir.join(LOCAL_WEIGHTS.name),
    ])
}

#[cfg(test)]
#[test]
fn reject_same_size_corruption_and_stop_between_hash_chunks() -> Result<()> {
    use std::cell::Cell;
    let tmp = NamedTempFile::new()?;
    tmp.as_file().set_len(TOKENIZER.bytes)?;
    let checks = Cell::new(0);
    let mut job = Job {
        voice: 0,
        stopped: &|| false,
        progress: &mut |_| {},
    };
    assert!(!TOKENIZER.valid(tmp.path(), &job)?);
    let stop = || {
        checks.set(checks.get() + 1);
        checks.get() == 2
    };
    job.stopped = &stop;
    assert_eq!(
        TOKENIZER.valid(tmp.path(), &job).unwrap_err().to_string(),
        "Speech cancelled"
    );
    Ok(())
}
