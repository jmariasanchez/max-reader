use super::*;
use hegel::{TestCase, generators as gs};
use std::io::Write;
use zip::{ZipWriter, write::SimpleFileOptions};

#[hegel::test]
fn references_stay_inside_archive(tc: TestCase) {
    let href = tc.draw(gs::text().max_size(128));
    if let Some(p) = resolve("Book/Text/book.opf", &href) {
        assert!(!p.contains([':', '\\', '\0']));
        assert!(p.split('/').all(|part| !matches!(part, "" | "." | "..")));
    }
    assert!(resolve("Book/Text/book.opf", &format!("../../%2e%2E/{href}")).is_none());
}

#[hegel::test]
fn encoded_filenames_roundtrip(tc: TestCase) {
    let number = tc.draw(gs::integers::<u32>());
    let href = format!("../Text/%C3%A9%20{number}%23.html#part");
    assert_eq!(
        resolve("OEBPS/Nav/toc.ncx", &href).unwrap(),
        format!("OEBPS/Text/é {number}#.html")
    );
}

#[test]
fn large_epub_is_lazy_and_seekable() -> Result<()> {
    let file = tempfile::NamedTempFile::new()?;
    let mut zip = ZipWriter::new(file.as_file());
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    for (name, contents) in [
        (
            "META-INF/container.xml",
            r#"<container><rootfiles><rootfile full-path="Book/book.opf"/></rootfiles></container>"#,
        ),
        (
            "Book/book.opf",
            r#"<package xmlns="http://www.idpf.org/2007/opf">
        <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>  A &amp; B </dc:title></metadata>
        <manifest>
          <item id="end" href="end.html" media-type="text/html"/>
          <item id="first" href="text/one%201.xhtml" media-type="application/xhtml+xml"/>
          <item id="big" href="big.html"/>
          <item id="nav" properties="nav" href="nav.xhtml"/>
          <item id="ncx" media-type="application/x-dtbncx+xml" href="toc.ncx"/>
        </manifest>
        <spine><itemref idref="nav"/><itemref idref="first"/><itemref idref="end" linear="no"/><itemref idref="big"/><itemref idref="end"/></spine></package>"#,
        ),
        (
            "Book/nav.xhtml",
            r#"<nav xmlns:epub="http://www.idpf.org/2007/ops" epub:type="toc"><a href="text/one%201.xhtml#foo">Part <b>One</b></a></nav>"#,
        ),
        (
            "Book/toc.ncx",
            r#"<ncx><navMap><navPoint><navLabel><text>Finale</text></navLabel><content src="end.html"/></navPoint></navMap></ncx>"#,
        ),
        (
            "Book/text/one 1.xhtml",
            r#"<head><title>omit</title></head><body><h1>Start</h1><script src="https://example.invalid/">bad</script><style>bad</style><p>H<i>ell</i>o &amp; 世界<br/>OK</p><p hidden>bad</p><span style="display: none !important">bad</span><iframe src="file:///etc/passwd">bad</iframe></body>"#,
        ),
        ("Book/end.html", "<p>Done</p>"),
    ] {
        zip.start_file(name, options)?;
        zip.write_all(contents.as_bytes())?;
    }
    // Exercise the inflated size limit without spending time on dense compression.
    zip.start_file("Book/big.html", options.compression_level(Some(1)))?;
    let block = vec![b'x'; MIB as usize];
    for _ in 0..33 {
        zip.write_all(&block)?;
    }
    zip.finish()?;
    let mut book = Epub::open(file.path())?;
    assert_eq!(book.title(), Some("A & B"));
    assert_eq!(book.len(), 3);
    assert_eq!(book.label(0), "Part One");
    assert_eq!(book.label(1), "Chapter 2");
    assert_eq!(book.label(2), "Finale");
    assert_eq!(book.text(2)?, "Done");
    assert!(book.text(1).unwrap_err().to_string().contains("too large"));
    assert_eq!(book.text(0)?, "Start\nHello & 世界\nOK");
    assert!(book.text(3).is_err());
    Ok(())
}
