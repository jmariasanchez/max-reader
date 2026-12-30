use std::{env, path::PathBuf, process::Command};

fn main() {
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    for (name, framework) in [("pdf_fixture", "CoreText"), ("pdf_outline", "PDFKit")] {
        let source = format!("../{name}.m");
        println!("cargo:rerun-if-changed={source}");
        let status = Command::new("clang")
            .args(["-fobjc-arc", &source, "-framework", "Foundation"])
            .args(["-framework", "CoreGraphics", "-framework", framework, "-o"])
            .arg(out.join(name))
            .status()
            .expect("run clang for PDF fixtures");
        assert!(status.success(), "compiling {source}: {status}");
    }
}
