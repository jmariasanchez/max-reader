#![cfg(target_os = "macos")]

use max_reader::{book::Book, pdf::Pdf};
use std::fmt::Write;

const TITLE: &str = "Observations from a long summer expedition across the northern mountain range";
const ABSTRACT: &str =
    "Abstract: We recorded the daily rainfall at six stations on both sides of the valley.";
const BODY: &str = "Measurements were taken at noon.";

fn fixture_with(bodies: Option<[&str; 3]>) -> String {
    let mut objects = vec![
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        "<< /Type /Pages /Count 3 /Kids [4 0 R 6 0 R 8 0 R] /MediaBox [0 0 600 800] /Resources << /Font << /F 3 0 R >> >> >>".into(),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".into(),
    ];
    for (i, number) in ["1", "- 2 -", "Page 3 of 3"].iter().enumerate() {
        let mut content = String::new();
        let mut line = |x, y, text: &str| {
            writeln!(content, "BT /F 12 Tf {x} {y} Td ({text}) Tj ET").unwrap();
        };
        line(50, 740, "Journal of Mountain Studies");
        if i == 0 && bodies.is_none() {
            line(50, 680, TITLE);
            line(50, 650, ABSTRACT);
        }
        if let Some(bodies) = bodies {
            line(50, 500, bodies[i]);
        } else if i < 2 {
            // Paint rows, not columns, so stream order is not reading order.
            for row in 1..=3 {
                line(50, 600 - row * 20, &format!("Left station {row}"));
                line(330, 600 - row * 20, &format!("Right station {row}"));
            }
        } else {
            line(50, 500, BODY);
            line(50, 480, "123");
            line(50, 460, BODY);
        }
        line(50, 50, "Research archive");
        line(280, 20, number);
        let stream = objects.len() + 2;
        objects.push(format!(
            "<< /Type /Page /Parent 2 0 R /Contents {stream} 0 R >>"
        ));
        objects.push(format!(
            "<< /Length {} >>\nstream\n{content}endstream",
            content.len()
        ));
    }
    let mut pdf = String::from("%PDF-1.7\n");
    let size = objects.len() + 1;
    let mut xref = format!("xref\n0 {size}\n0000000000 65535 f \n");
    for (i, object) in objects.iter().enumerate() {
        writeln!(xref, "{:010} 00000 n ", pdf.len()).unwrap();
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", i + 1).unwrap();
    }
    let offset = pdf.len();
    format!("{pdf}{xref}trailer\n<< /Size {size} /Root 1 0 R >>\nstartxref\n{offset}\n%%EOF\n")
}

fn fixture() -> String {
    fixture_with(None)
}

#[test]
fn stitch_after_pdfkit_margin_suppression() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("break.pdf");
    std::fs::write(
        &path,
        fixture_with(Some([
            "Introduction.",
            "We reached the",
            "other shore. Later we left.",
        ])),
    )?;
    let mut book = Book::open(&path)?;
    let left = book.page(Some(path.clone()), 1)?;
    let right = book.page(Some(path), 2)?;
    assert_eq!((left.index, right.index, right.count), (1, 2, 3));
    assert_eq!(left.label, "Page 2");
    assert_eq!(right.label, "Page 3");
    assert_eq!(left.phrases, ["We reached the"]);
    assert_eq!(right.phrases, ["other shore.", "Later we left."]);
    let (text, turn) = left.speech(0, Some(&right));
    assert_eq!(text, "We reached the other shore.");
    assert!(turn.is_some_and(|f| f > 0. && f < 1.));
    assert_eq!(right.speech(0, None), ("other shore.".into(), None));
    assert_eq!(book.passages(2, false)?, right.phrases);
    Ok(())
}

#[test]
fn columns_and_running_margins_on_direct_jump() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("layout.pdf");
    std::fs::write(&path, fixture())?;
    let columns = "Left station 1 Left station 2 Left station 3 Right station 1 Right station 2 Right station 3";
    let first = format!("Journal of Mountain Studies {TITLE} {ABSTRACT} {columns}");
    let single = format!("{BODY} 123 {BODY}");
    for embedded in [true, false] {
        let mut pdf = Pdf::open(&path)?;
        assert_eq!(pdf.len(), 3);
        for (index, expected) in [(1, columns), (0, first.as_str()), (2, single.as_str())] {
            let text = if embedded {
                pdf.embedded_text(index)?
            } else {
                pdf.text(index)?
            };
            assert_eq!(
                text.split_whitespace().collect::<Vec<_>>().join(" "),
                expected,
                "index={index}, embedded={embedded}"
            );
        }
    }
    Ok(())
}
