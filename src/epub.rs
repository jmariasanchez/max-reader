//! File-backed EPUB reader. Only the requested spine item is inflated for reading.
use anyhow::{Context, Result, ensure};
use roxmltree::{Document, Node, ParsingOptions};
use scraper::{ElementRef, Html};
use std::{
    collections::HashMap,
    fs::File,
    io::{BufReader, Read},
    path::Path,
};
use zip::ZipArchive;

#[cfg(test)]
mod tests;

type Archive = ZipArchive<BufReader<File>>;
const MIB: u64 = 1024 * 1024;

pub struct Epub {
    archive: Archive,
    title: Option<String>,
    chapters: Vec<usize>,
    labels: HashMap<usize, String>,
}

impl Epub {
    pub fn open(path: &Path) -> Result<Self> {
        let mut archive =
            ZipArchive::new(BufReader::new(File::open(path)?)).context("Invalid EPUB ZIP")?;
        let container = read(&mut archive, "META-INF/container.xml", MIB)?;
        let container = xml(&container)?;
        let package = container
            .descendants()
            .find(|n| n.has_tag_name("rootfile"))
            .and_then(|n| n.attribute("full-path"))
            .context("Missing EPUB package path")?;
        let opf = read(&mut archive, package, 16 * MIB)?;
        let doc = xml(&opf)?;
        let root = doc.root_element();
        ensure!(root.has_tag_name("package"), "Invalid EPUB package");
        let child = |tag: &str| root.children().find(|n| n.has_tag_name(tag));
        let title = child("metadata")
            .and_then(|m| m.children().find(|n| n.has_tag_name("title")))
            .and_then(label_text);
        let manifest = child("manifest").context("Missing EPUB manifest")?;
        let spine = child("spine").context("Missing EPUB spine")?;
        let mut items = HashMap::new();
        let mut nav = None;
        let mut ncx = None;
        for item in manifest.children().filter(|n| n.has_tag_name("item")) {
            let Some(id) = item.attribute("id") else {
                continue;
            };
            let media = item.attribute("media-type").unwrap_or_default();
            let is_nav = item
                .attribute("properties")
                .unwrap_or_default()
                .split_whitespace()
                .any(|p| p == "nav");
            let is_ncx = media == "application/x-dtbncx+xml" || spine.attribute("toc") == Some(id);
            if !is_nav && !is_ncx && !matches!(media, "" | "application/xhtml+xml" | "text/html") {
                continue;
            }
            let Some(name) = item.attribute("href").and_then(|h| resolve(package, h)) else {
                continue;
            };
            if is_nav {
                nav = Some(name);
            } else if is_ncx {
                ncx = Some(name);
            } else if let Some(index) = archive.index_for_name(&name) {
                ensure!(items.insert(id, index).is_none(), "Duplicate EPUB item ID");
            }
        }
        let chapters: Vec<_> = spine
            .children()
            .filter(|n| n.has_tag_name("itemref") && n.attribute("linear") != Some("no"))
            .filter_map(|n| items.get(n.attribute("idref")?).copied())
            .collect();
        ensure!(
            !chapters.is_empty(),
            "No readable HTML chapters in EPUB spine"
        );
        // Navigation is optional. A broken TOC shouldn't block reading the book.
        let mut labels = HashMap::new();
        for name in [nav, ncx].into_iter().flatten() {
            if let Ok(data) = read(&mut archive, &name, 8 * MIB)
                && let Ok(toc) = xml(&data)
            {
                collect_labels(&archive, &name, &toc, &mut labels);
            }
        }
        Ok(Self {
            archive,
            title,
            chapters,
            labels,
        })
    }

    pub fn len(&self) -> usize {
        self.chapters.len()
    }
    pub fn is_empty(&self) -> bool {
        self.chapters.is_empty()
    }
    pub fn title(&self) -> Option<&str> {
        self.title.as_deref()
    }
    pub fn label(&self, index: usize) -> String {
        self.chapters
            .get(index)
            .and_then(|i| self.labels.get(i))
            .cloned()
            .unwrap_or_else(|| format!("Chapter {}", index.saturating_add(1)))
    }
    pub fn text(&mut self, index: usize) -> Result<String> {
        let &entry = self
            .chapters
            .get(index)
            .context("EPUB chapter index out of bounds")?;
        let name = self
            .archive
            .name_for_index(entry)
            .context("Missing chapter")?
            .context("Invalid EPUB chapter name")?
            .into_owned();
        let source = read(&mut self.archive, &name, 32 * MIB)?;
        ensure!(
            source.matches('<').count() <= 500_000,
            "EPUB chapter markup too complex"
        );
        let html = Html::parse_document(&source);
        drop(source);
        let mut text = String::new();
        visit(html.root_element(), 0, &mut text)?;
        text.truncate(text.trim_end().len());
        Ok(text)
    }
}

fn read(archive: &mut Archive, name: &str, limit: u64) -> Result<String> {
    let entry = archive
        .by_name(name)
        .with_context(|| format!("Cannot open EPUB entry {name}"))?;
    ensure!(entry.size() <= limit, "EPUB entry too large: {name}");
    let mut data = String::new();
    entry
        .take(limit + 1)
        .read_to_string(&mut data)
        .with_context(|| format!("Cannot read UTF-8 EPUB entry {name}"))?;
    ensure!(data.len() as u64 <= limit, "EPUB entry too large: {name}");
    Ok(data)
}

fn xml(data: &str) -> Result<Document<'_>> {
    Ok(Document::parse_with_options(
        data,
        ParsingOptions {
            nodes_limit: 500_000,
            ..Default::default()
        },
    )?)
}

// Decode before normalizing dot segments. Paths are only ever ZIP lookup keys.
fn resolve(base: &str, href: &str) -> Option<String> {
    let href = href.split(['#', '?']).next()?;
    let path = percent_encoding::percent_decode_str(href)
        .decode_utf8()
        .ok()?;
    if path.is_empty() || path.starts_with('/') || path.contains([':', '\\', '\0']) {
        return None;
    }
    let mut parts: Vec<_> = base.split('/').collect();
    parts.pop();
    for part in path.split('/') {
        match part {
            "" | "." => (),
            ".." => {
                parts.pop()?;
            }
            _ => parts.push(part),
        }
    }
    (!parts.is_empty()).then(|| parts.join("/"))
}

fn label_text(node: Node<'_, '_>) -> Option<String> {
    let text: String = node
        .descendants()
        .filter(|n| n.is_text())
        .filter_map(|n| n.text())
        .flat_map(str::chars)
        .take(512)
        .collect();
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    (!text.is_empty()).then_some(text)
}

fn collect_labels(
    archive: &Archive,
    base: &str,
    toc: &Document<'_>,
    labels: &mut HashMap<usize, String>,
) {
    let root = toc
        .descendants()
        .find(|n| {
            n.has_tag_name("nav")
                && n.attributes()
                    .any(|a| a.name() == "type" && a.value().split_whitespace().any(|s| s == "toc"))
        })
        .unwrap_or(toc.root_element());
    for node in root.descendants() {
        let (href, label) = if node.has_tag_name("a") {
            (node.attribute("href"), Some(node))
        } else if node.has_tag_name("navPoint") {
            (
                node.children()
                    .find(|n| n.has_tag_name("content"))
                    .and_then(|n| n.attribute("src")),
                node.children().find(|n| n.has_tag_name("navLabel")),
            )
        } else {
            continue;
        };
        if let Some(index) = href
            .and_then(|h| resolve(base, h))
            .and_then(|p| archive.index_for_name(&p))
            && let Some(text) = label.and_then(label_text)
        {
            labels.entry(index).or_insert(text);
        }
    }
}

fn visit(el: ElementRef<'_>, depth: usize, out: &mut String) -> Result<()> {
    ensure!(depth <= 128, "EPUB markup nested too deeply");
    let name = el.value().name();
    if matches!(
        name,
        "head"
            | "script"
            | "style"
            | "noscript"
            | "template"
            | "nav"
            | "iframe"
            | "object"
            | "svg"
            | "canvas"
            | "form"
            | "audio"
            | "video"
    ) || el.attr("hidden").is_some()
        || el.attr("aria-hidden") == Some("true")
        || el.attr("style").is_some_and(|s| {
            s.split(';')
                .filter_map(|r| r.split_once(':'))
                .any(|(k, v)| {
                    let v = v.split('!').next().unwrap_or_default().trim();
                    (k.trim().eq_ignore_ascii_case("display") && v.eq_ignore_ascii_case("none"))
                        || (k.trim().eq_ignore_ascii_case("visibility")
                            && v.eq_ignore_ascii_case("hidden"))
                })
        })
    {
        return Ok(());
    }
    let block = matches!(
        name,
        "br" | "hr"
            | "p"
            | "div"
            | "section"
            | "article"
            | "aside"
            | "blockquote"
            | "pre"
            | "li"
            | "dt"
            | "dd"
            | "h1"
            | "h2"
            | "h3"
            | "h4"
            | "h5"
            | "h6"
            | "tr"
            | "td"
            | "th"
            | "figure"
            | "figcaption"
    );
    let boundary = |s: &mut String| {
        if s.ends_with(' ') {
            s.pop();
        }
        if block && !s.is_empty() && !s.ends_with('\n') {
            s.push('\n');
        }
    };
    if block {
        boundary(out);
    }
    for node in el.children() {
        if let Some(child) = ElementRef::wrap(node) {
            visit(child, depth + 1, out)?;
        } else if let Some(text) = node.value().as_text() {
            for c in text.chars() {
                if c.is_whitespace() {
                    if !out.is_empty() && !out.ends_with([' ', '\n']) {
                        out.push(' ');
                    }
                } else if !c.is_control() {
                    out.push(c);
                }
            }
        }
    }
    if block {
        boundary(out);
    }
    Ok(())
}
