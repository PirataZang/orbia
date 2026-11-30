//! Arquivos anexados (PDF, Word, Excel, texto…): ficam na pasta da conversa e o Orbia extrai o texto
//! uma vez, para mandar junto da mensagem a qualquer IA (o Ollama não lê arquivo sozinho).

use calamine::Reader;
use serde::{Deserialize, Serialize};
use std::io::{Cursor, Read};
use std::path::Path;

pub const MAX_BYTES: usize = 25 * 1024 * 1024;
/// Texto mandado à IA por arquivo; o resto é cortado com aviso.
const MAX_CHARS: usize = 80_000;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct FileRef {
    pub name: String,
    pub size: u64,
    /// pdf | doc | sheet | text | other
    pub kind: String,
}

/// Nome seguro e único dentro da pasta da conversa.
fn safe_name(dir: &Path, original: &str) -> String {
    let base = original.rsplit(['/', '\\']).next().unwrap_or("");
    let mut s: String = base
        .chars()
        .map(|c| if c.is_alphanumeric() || " .-_()".contains(c) { c } else { '_' })
        .collect();
    s = s.trim().trim_start_matches('.').to_string();
    if s.chars().count() > 80 {
        let ext = s.rsplit_once('.').map(|(_, e)| e.to_string()).filter(|e| e.len() <= 8);
        let stem: String = s.chars().take(70).collect();
        s = ext.map(|e| format!("{stem}.{e}")).unwrap_or(stem);
    }
    if s.is_empty() || s.ends_with(".orbia.txt") {
        s = "arquivo".into();
    }
    let mut name = s.clone();
    let mut i = 2;
    while dir.join(&name).exists() {
        name = format!("{i}-{s}");
        i += 1;
    }
    name
}

fn ext(name: &str) -> String {
    name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default()
}

/// Lê o texto de um arquivo. `Ok(None)` = tipo que o Orbia não sabe ler.
fn extract(name: &str, bytes: &[u8]) -> Result<(String, Option<String>), String> {
    let e = ext(name);
    let text = match e.as_str() {
        "pdf" => {
            let b = bytes.to_vec();
            // ponytail: pdf-extract pode entrar em pânico em PDFs estranhos; catch_unwind segura.
            let t = std::panic::catch_unwind(move || pdf_extract::extract_text_from_mem(&b))
                .map_err(|_| "Não consegui ler este PDF.".to_string())?
                .map_err(|e| format!("Não consegui ler este PDF: {e}"))?;
            if t.trim().is_empty() {
                return Ok(("pdf".into(), Some("(O PDF não tem texto selecionável. Talvez seja uma digitalização.)".into())));
            }
            ("pdf", t)
        }
        "docx" | "docm" => ("doc", office_xml(bytes, |n| n == "word/document.xml")?),
        "pptx" => ("doc", office_xml(bytes, |n| n.starts_with("ppt/slides/slide") && n.ends_with(".xml"))?),
        "odt" | "odp" => ("doc", office_xml(bytes, |n| n == "content.xml")?),
        "xlsx" | "xlsm" | "xls" | "xlsb" | "ods" => ("sheet", sheets(bytes)?),
        _ => match std::str::from_utf8(bytes) {
            Ok(t) if !t.contains('\0') => ("text", t.to_string()),
            _ => return Ok(("other".into(), None)),
        },
    };
    Ok((text.0.into(), Some(text.1)))
}

/// Texto dos XMLs de um arquivo do Office/LibreOffice (zip), na ordem das partes.
fn office_xml(bytes: &[u8], want: impl Fn(&str) -> bool) -> Result<String, String> {
    let bad = |e: &dyn std::fmt::Display| format!("Não consegui abrir o documento: {e}");
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|e| bad(&e))?;
    let mut parts: Vec<String> = zip.file_names().filter_map(Result::ok).filter(|n| want(n)).map(String::from).collect();
    // slide2 antes de slide10
    parts.sort_by_key(|n| (n.len(), n.clone()));
    let mut out = String::new();
    for p in parts {
        let mut xml = String::new();
        zip.by_name(&p).map_err(|e| bad(&e))?.read_to_string(&mut xml).map_err(|e| bad(&e))?;
        out.push_str(&xml_text(&xml));
        out.push('\n');
    }
    Ok(out)
}

fn xml_text(xml: &str) -> String {
    use quick_xml::events::Event;
    let mut r = quick_xml::Reader::from_str(xml);
    let mut out = String::new();
    loop {
        match r.read_event() {
            Ok(Event::Text(t)) => out.push_str(&t.xml_content(quick_xml::XmlVersion::Implicit1_0)),
            Ok(Event::GeneralRef(g)) => {
                if let Ok(Some(c)) = g.resolve_char_ref() {
                    out.push(c);
                    continue;
                }
                let name = g.xml_content(quick_xml::XmlVersion::Implicit1_0);
                out.push_str(match name.as_ref() {
                    "amp" => "&",
                    "lt" => "<",
                    "gt" => ">",
                    "quot" => "\"",
                    "apos" => "'",
                    _ => "",
                })
            }
            Ok(Event::Empty(e)) => match e.local_name().as_ref() {
                "tab" => out.push('\t'),
                "br" | "line-break" => out.push('\n'),
                _ => {}
            },
            Ok(Event::End(e)) if matches!(e.local_name().as_ref(), "p" | "h") => out.push('\n'),
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    out
}

fn sheets(bytes: &[u8]) -> Result<String, String> {
    let mut wb = calamine::open_workbook_auto_from_rs(Cursor::new(bytes)).map_err(|e| format!("Não consegui abrir a planilha: {e}"))?;
    let mut out = String::new();
    for name in wb.sheet_names() {
        let Ok(range) = wb.worksheet_range(&name) else { continue };
        out.push_str(&format!("## Aba: {name}\n"));
        for row in range.rows() {
            let cells: Vec<String> = row.iter().map(|c| c.to_string().replace(['\n', '\t'], " ")).collect();
            if cells.iter().any(|c| !c.is_empty()) {
                out.push_str(&cells.join("\t"));
                out.push('\n');
            }
            if out.len() > MAX_CHARS * 4 {
                break;
            }
        }
        out.push('\n');
    }
    Ok(out)
}

fn cache(dir: &Path, name: &str) -> std::path::PathBuf {
    dir.join(".orbia").join(format!("{name}.txt"))
}

/// Grava o arquivo na pasta da conversa e guarda o texto extraído.
pub fn save(dir: &Path, original: &str, bytes: &[u8]) -> Result<FileRef, String> {
    if bytes.len() > MAX_BYTES {
        return Err(format!("“{original}” passa de 25 MB."));
    }
    let name = safe_name(dir, original);
    std::fs::write(dir.join(&name), bytes).map_err(|e| e.to_string())?;
    let (kind, text) = match extract(&name, bytes) {
        Ok(r) => r,
        Err(e) => ("other".into(), Some(format!("({e})"))),
    };
    if let Some(t) = text {
        let c = cache(dir, &name);
        let _ = std::fs::create_dir_all(c.parent().unwrap());
        std::fs::write(c, t).map_err(|e| e.to_string())?;
    }
    Ok(FileRef { name, size: bytes.len() as u64, kind })
}

/// Bloco que vai junto da mensagem. `cli`: a IA roda na pasta e pode abrir o original.
pub fn prompt(dir: &Path, files: &[FileRef], cli: bool) -> String {
    let mut s = String::new();
    for f in files {
        s.push_str(&format!("\n\n--- Arquivo anexado: {} ---\n", f.name));
        if cli {
            s.push_str(&format!("(O original está na pasta atual: ./{})\n", f.name));
        }
        match std::fs::read_to_string(cache(dir, &f.name)) {
            Ok(t) => {
                let n = t.chars().count();
                if n > MAX_CHARS {
                    s.extend(t.chars().take(MAX_CHARS));
                    s.push_str(&format!("\n[… texto cortado: mostrando {MAX_CHARS} de {n} caracteres]"));
                } else {
                    s.push_str(t.trim_end());
                }
            }
            Err(_) if cli => s.push_str("(O Orbia não lê este tipo de arquivo. Abra o original se conseguir.)"),
            Err(_) => s.push_str("(O Orbia não consegue ler este tipo de arquivo.)"),
        }
        s.push_str(&format!("\n--- fim de {} ---", f.name));
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn zip_with(entries: &[(&str, &str)]) -> Vec<u8> {
        let mut w = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for (n, c) in entries {
            w.start_file(*n, zip::write::SimpleFileOptions::default()).unwrap();
            w.write_all(c.as_bytes()).unwrap();
        }
        w.finish().unwrap().into_inner()
    }

    #[test]
    fn reads_documents() {
        let dir = std::env::temp_dir().join(format!("orbia-files-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let docx = zip_with(&[(
            "word/document.xml",
            r#"<w:document xmlns:w="x"><w:body><w:p><w:r><w:t>Olá &amp; tchau</w:t></w:r></w:p><w:p><w:r><w:t>A</w:t><w:tab/><w:t>B</w:t></w:r></w:p></w:body></w:document>"#,
        )]);
        let f = save(&dir, "../Relatório final.docx", &docx).unwrap();
        assert_eq!((f.name.as_str(), f.kind.as_str()), ("Relatório final.docx", "doc"));
        let p = prompt(&dir, &[f.clone()], false);
        assert!(p.contains("Olá & tchau\nA\tB"), "{p}");
        assert!(!p.contains("pasta atual"));
        assert!(prompt(&dir, &[f], true).contains("./Relatório final.docx"));

        let pptx = zip_with(&[("ppt/slides/slide10.xml", "<p:sld><a:p><a:t>dez</a:t></a:p></p:sld>"), ("ppt/slides/slide2.xml", "<p:sld><a:p><a:t>dois</a:t></a:p></p:sld>")]);
        let f = save(&dir, "aula.pptx", &pptx).unwrap();
        let p = prompt(&dir, &[f], false);
        assert!(p.find("dois").unwrap() < p.find("dez").unwrap());

        let f = save(&dir, "notas.csv", "a,b\n1,2".as_bytes()).unwrap();
        assert_eq!(f.kind, "text");
        let again = save(&dir, "notas.csv", b"x").unwrap();
        assert_eq!(again.name, "2-notas.csv", "não sobrescreve outro anexo");

        let f = save(&dir, "foto.zip", &[0x50, 0x4b, 0, 0, 0xff]).unwrap();
        assert_eq!(f.kind, "other");
        assert!(prompt(&dir, &[f], false).contains("não consegue ler"));

        let f = save(&dir, "quebrado.docx", b"isto nao e zip").unwrap();
        assert!(prompt(&dir, &[f], false).contains("Não consegui abrir o documento"));

        let big = "x".repeat(MAX_CHARS + 10);
        let f = save(&dir, "grande.txt", big.as_bytes()).unwrap();
        assert!(prompt(&dir, &[f], false).contains("texto cortado"));

        assert!(save(&dir, "enorme.bin", &vec![0; MAX_BYTES + 1]).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Lê arquivos reais: `ORBIA_FILE=/caminho/arquivo.pdf cargo test real_file -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn real_file() {
        let path = std::env::var("ORBIA_FILE").unwrap();
        let dir = std::env::temp_dir().join(format!("orbia-real-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = save(&dir, &path, &std::fs::read(&path).unwrap()).unwrap();
        let p = prompt(&dir, &[f.clone()], false);
        println!("{f:?}\n{}", &p[..p.len().min(1500)]);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
