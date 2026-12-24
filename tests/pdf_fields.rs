#![cfg(target_os = "macos")]

use max_reader::pdf::Pdf;
use std::fmt::Write;

fn fixture() -> String {
    let content = "BT /Helv 12 Tf 20 200 Td (Existing) Tj ET";
    let mut objects = vec![
        "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [8 0 R 9 0 R 10 0 R 11 0 R 12 0 R 13 0 R 14 0 R 15 0 R] /DA (/Helv 12 Tf 0 g) /DR << /Font << /Helv 6 0 R >> >> >> >>".to_string(),
        "<< /Type /Pages /Count 3 /Kids [3 0 R 4 0 R 5 0 R] /MediaBox [0 0 400 400] /CropBox [0 0 300 300] /Resources << /Font << /Helv 6 0 R >> >> >>".into(),
        "<< /Type /Page /Parent 2 0 R /Contents [] /Annots [8 0 R 9 0 R] >>".into(),
        "<< /Type /Page /Parent 2 0 R /Contents 7 0 R /Annots [10 0 R 11 0 R] >>".into(),
        "<< /Type /Page /Parent 2 0 R /Contents [] /Annots [12 0 R 13 0 R 14 0 R 15 0 R] >>".into(),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".into(),
        format!("<< /Length {} >>\nstream\n{content}\nendstream", content.len()),
    ];
    for (y, field) in [
        (100, "/FT /Tx /V (Ada) /F 1"),
        (150, "/FT /Ch /Opt [[(NY) (New York)] (Other)] /V (NY)"),
        (100, "/FT /Tx /V (Existing)"),
        (150, "/FT /Tx /V (Added)"),
        (100, "/FT /Tx /Ff 8192 /V (Password)"),
        (150, "/FT /Tx /F 2 /V (Hidden)"),
        (200, "/FT /Tx /F 36 /V (Print only)"),
        (350, "/FT /Tx /V (Outside crop)"),
    ] {
        objects.push(format!(
            "<< /Type /Annot /Subtype /Widget /T (field{}) /Rect [10 {y} 180 {}] {field} >>",
            objects.len(),
            y + 20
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

#[test]
fn visible_fields_supplement_page_text() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("fields.pdf");
    std::fs::write(&path, fixture())?;
    let mut pdf = Pdf::open(&path)?;
    let form = pdf.embedded_text(0)?;
    assert_eq!(form.trim(), "Ada\nNew York");
    assert_eq!(pdf.text(0)?, form);
    assert_eq!(pdf.embedded_text(1)?.trim(), "Existing\nAdded");
    assert!(pdf.embedded_text(2)?.trim().is_empty());
    Ok(())
}

#[test]
fn blank_sheet_without_visible_text_returns_no_passages() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("blank.pdf");
    std::fs::write(&path, fixture())?;
    assert!(Pdf::open(&path)?.text(2)?.is_empty());
    Ok(())
}
