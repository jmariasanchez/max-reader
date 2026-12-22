fn main() {
    println!("cargo:rerun-if-changed=src/pdf/native.m");
    cc::Build::new()
        .file("src/pdf/native.m")
        .flag("-fobjc-arc")
        .compile("reader_pdf");
    println!("cargo:rerun-if-changed=src/media/native.m");
    cc::Build::new()
        .file("src/media/native.m")
        .flag("-fobjc-arc")
        .compile("reader_media");
    println!("cargo:rerun-if-changed=src/speech/aac.m");
    cc::Build::new()
        .file("src/speech/aac.m")
        .compile("reader_aac");
    println!("cargo:rustc-link-arg=-Wl,-weak_framework,MediaPlayer");
    for framework in [
        "Foundation",
        "PDFKit",
        "CoreGraphics",
        "AudioToolbox",
        "CoreFoundation",
    ] {
        println!("cargo:rustc-link-lib=framework={framework}");
    }
    println!("cargo:rustc-link-lib=objc");
}
