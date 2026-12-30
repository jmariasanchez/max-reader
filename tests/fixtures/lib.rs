use std::{io, path::Path, process::Command};

pub fn mixed(path: &Path) -> io::Result<()> {
    generate("pdf_fixture", &[path])
}

pub fn outlines(plain: &Path, nested: &Path) -> io::Result<()> {
    generate("pdf_outline", &[plain, nested])
}

fn generate(name: &str, paths: &[&Path]) -> io::Result<()> {
    let status = Command::new(Path::new(env!("OUT_DIR")).join(name))
        .args(paths)
        .status()?;
    if !status.success() {
        return Err(io::Error::other(format!("{name}: {status}")));
    }
    Ok(())
}
