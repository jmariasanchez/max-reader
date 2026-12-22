use anyhow::{Context, Result, ensure};
use qppocr::{Engine, ModelSource, Tier};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::Path,
    time::Duration,
};

const DET: &str = "https://huggingface.co/PaddlePaddle/PP-OCRv6_tiny_det_onnx/resolve/2ba1506c0380b8f0b03dd142459aac66d4421f6c";
const REC: &str = "https://huggingface.co/PaddlePaddle/PP-OCRv6_tiny_rec_onnx/resolve/2612ab37152ae0a677521bae4e1e3d4fb4cf7c30";

fn asset(dir: &Path, name: &str, url: String, hash: &str) -> Result<Vec<u8>> {
    const LIMIT: u64 = 8 * 1024 * 1024;
    let path = dir.join(name);
    let valid = |data: &[u8]| format!("{:x}", Sha256::digest(data)) == hash;
    if let Ok(file) = fs::File::open(&path) {
        let mut bytes = Vec::new();
        file.take(LIMIT).read_to_end(&mut bytes)?;
        if valid(&bytes) {
            return Ok(bytes);
        }
    }
    crate::check_download(name)?;
    let mut response = ureq::get(&url)
        .config()
        .https_only(true)
        .timeout_global(Some(Duration::from_secs(90)))
        .build()
        .call()
        .with_context(|| format!("Cannot download OCR {name} from Hugging Face"))?;
    let bytes = response
        .body_mut()
        .with_config()
        .limit(LIMIT)
        .read_to_vec()?;
    ensure!(valid(&bytes), "OCR {name} failed SHA-256 verification");
    let mut temp = tempfile::NamedTempFile::new_in(dir)?;
    temp.write_all(&bytes)?;
    temp.persist(path)?;
    Ok(bytes)
}

fn cache_dir() -> Result<std::path::PathBuf> {
    Ok(dirs::cache_dir()
        .context("No cache directory for OCR")?
        .join("max-reader/ppocr-v6-tiny"))
}

/// Size-only cache hint for all three pinned files. Does not hash, download or load models.
pub fn ocr_cached() -> bool {
    let Ok(dir) = cache_dir() else {
        return false;
    };
    [
        ("det.onnx", 1_780_590),
        ("rec.onnx", 4_462_639),
        ("inference.yml", 55_571),
    ]
    .into_iter()
    .all(|(name, size)| {
        dir.join(name)
            .metadata()
            .is_ok_and(|m| m.is_file() && m.len() == size)
    })
}

/// Verify or download pinned OCR assets and load the engine without reading a page.
pub fn prepare_ocr() -> Result<()> {
    load().map(drop)
}

pub(super) fn load() -> Result<Engine> {
    let dir = cache_dir()?;
    fs::create_dir_all(&dir)?;
    let det = asset(
        &dir,
        "det.onnx",
        format!("{DET}/inference.onnx"),
        "193bab7a04fca699a6c82e6abb5b81bdb28177f0abd4062552b04908dafb19f8",
    )?;
    let rec = asset(
        &dir,
        "rec.onnx",
        format!("{REC}/inference.onnx"),
        "9ef676d6ed3c88256a2d92c640c44f25b0c40947e111b14b8be8f594091563e6",
    )?;
    let labels = asset(
        &dir,
        "inference.yml",
        format!("{REC}/inference.yml"),
        "66170210bad538e83fff3c4a3867e547d6bf20b50d64b20347c4b913f3034ea1",
    )?;
    // Only this hash-pinned export: one Unicode scalar per item, optionally
    // single-quoted. YAML represents an apostrophe with two apostrophes.
    let (_, items) = std::str::from_utf8(&labels)?
        .split_once("  character_dict:\n")
        .context("Missing OCR dictionary")?;
    let mut dict = String::new();
    for line in items.lines() {
        let value = line
            .strip_prefix("  - ")
            .context("Invalid OCR dictionary")?;
        let label = match value {
            "''''" => "'",
            s => s.trim_matches('\''),
        };
        ensure!(label.chars().count() == 1, "Invalid OCR label");
        dict.push_str(label);
        dict.push('\n');
    }
    ensure!(dict.lines().count() == 6904, "Incomplete OCR dictionary");
    Engine::builder()
        .tier(Tier::Tiny)
        .detect_orientation(false)
        .build_with(ModelSource::Bytes {
            det,
            rec,
            dict: Some(dict),
            cls: None,
        })
        .context("Loading PP-OCRv6 Tiny")
}
