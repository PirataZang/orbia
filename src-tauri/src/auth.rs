//! Aba Conta: status do login de cada IA e os comandos oficiais de entrar e sair.

use crate::tools;
use serde::Serialize;
use serde_json::Value;
use std::io::{Read, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Stdio};
use std::sync::{Arc, Mutex};

#[derive(Serialize, Default)]
pub struct Account {
    pub logged_in: bool,
    /// (rótulo, valor) para mostrar.
    pub facts: Vec<(String, String)>,
    /// O Orbia consegue fazer o login desta IA.
    pub can_login: bool,
    pub note: String,
}

fn run(kind: &str, args: &[&str]) -> Result<(bool, String), String> {
    let bin = tools::find(kind).ok_or_else(|| format!("Não achei o comando `{kind}` neste PC."))?;
    let out = tools::command(&bin).args(args).stdin(Stdio::null()).output().map_err(|e| e.to_string())?;
    let mut text = String::from_utf8_lossy(&out.stdout).to_string();
    text.push_str(&String::from_utf8_lossy(&out.stderr));
    Ok((out.status.success(), strip_ansi(text.trim())))
}

pub fn claude_account(v: &Value) -> Account {
    let s = |k: &str| v[k].as_str().unwrap_or("").to_string();
    let mut facts = vec![];
    let method = match s("authMethod").as_str() {
        "claude.ai" => "Assinatura do Claude".to_string(),
        "console" | "api_key" | "apiKey" => "Console da Anthropic (cobrança por uso da API)".to_string(),
        "" => String::new(),
        m => m.to_string(),
    };
    for (label, value) in [("Conta", s("email")), ("Plano", capitalize(&s("subscriptionType"))), ("Forma de login", method)] {
        if !value.is_empty() {
            facts.push((label.to_string(), value));
        }
    }
    Account { logged_in: v["loggedIn"] == true, facts, can_login: true, note: String::new() }
}

fn capitalize(s: &str) -> String {
    let mut c = s.chars();
    c.next().map(|f| f.to_uppercase().chain(c).collect()).unwrap_or_default()
}

fn gemini_account(home: &Path) -> Account {
    let note = "O Gemini CLI só faz login dentro da tela dele. Abra um terminal, rode `gemini` e escolha Login with Google.".to_string();
    if std::env::var_os("GEMINI_API_KEY").is_some() {
        return Account { logged_in: true, facts: vec![("Forma de login".into(), "Chave de API (GEMINI_API_KEY)".into())], can_login: false, note };
    }
    let dir = home.join(".gemini");
    let email = std::fs::read_to_string(dir.join("google_accounts.json"))
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| v["active"].as_str().map(String::from));
    let logged_in = dir.join("oauth_creds.json").is_file();
    let mut facts = vec![];
    if let Some(e) = email.filter(|_| logged_in) {
        facts.push(("Conta".into(), e));
    }
    Account { logged_in, facts, can_login: false, note }
}

fn ollama_account() -> Account {
    let note = "Só precisa de conta para usar os modelos na nuvem do ollama.com. Os modelos baixados funcionam sem login.".to_string();
    match ureq::post("http://127.0.0.1:11434/api/me").timeout(std::time::Duration::from_secs(3)).call() {
        Ok(r) => {
            let v: Value = r.into_string().ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
            let facts = [("Conta", "name"), ("E-mail", "email")]
                .iter()
                .filter_map(|(l, k)| v[*k].as_str().filter(|s| !s.is_empty()).map(|s| (l.to_string(), s.to_string())))
                .collect();
            Account { logged_in: true, facts, can_login: true, note }
        }
        Err(ureq::Error::Status(..)) => Account { logged_in: false, can_login: true, note, ..Default::default() },
        Err(_) => Account { note: "O Ollama não está rodando, então não dá para ver a conta agora.".into(), can_login: true, ..Default::default() },
    }
}

pub fn account(kind: &str) -> Result<Account, String> {
    match kind {
        "claude" => {
            let (_, out) = run("claude", &["auth", "status"])?;
            let v: Value = serde_json::from_str(&out).map_err(|_| format!("Resposta inesperada do Claude Code: {out}"))?;
            Ok(claude_account(&v))
        }
        "codex" => {
            let (ok, out) = run("codex", &["login", "status"])?;
            Ok(Account { logged_in: ok, facts: vec![("Status".into(), out)], can_login: true, note: String::new() })
        }
        "gemini" => Ok(gemini_account(&crate::settings::home())),
        "ollama" => Ok(ollama_account()),
        _ => Err("IA desconhecida.".into()),
    }
}

pub fn logout(kind: &str) -> Result<String, String> {
    let args: &[&str] = match kind {
        "claude" => &["auth", "logout"],
        "codex" => &["logout"],
        "ollama" => &["signout"],
        _ => return Err("O Orbia não faz logout desta IA.".into()),
    };
    match run(kind, args)? {
        (true, out) => Ok(out),
        (false, out) => Err(if out.is_empty() { "Não deu para sair.".into() } else { out }),
    }
}

/// Tira cores e links de terminal (CSI e OSC) da saída.
pub fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut it = s.chars().peekable();
    while let Some(c) = it.next() {
        if c != '\x1b' {
            out.push(c);
            continue;
        }
        match it.next() {
            Some('[') => {
                for c in it.by_ref() {
                    if ('@'..='~').contains(&c) {
                        break;
                    }
                }
            }
            Some(']') => {
                while let Some(c) = it.next() {
                    if c == '\x07' || (c == '\x1b' && it.next_if_eq(&'\\').is_some()) {
                        break;
                    }
                }
            }
            _ => {}
        }
    }
    out
}

// ---------- login em andamento ----------

pub struct Session {
    child: Child,
    stdin: Option<ChildStdin>,
}

#[derive(Default)]
pub struct Logins(pub Mutex<Option<Session>>);

impl Logins {
    pub fn cancel(&self) {
        if let Some(mut s) = self.0.lock().unwrap().take() {
            let _ = s.child.kill();
            let _ = s.child.wait();
        }
    }

    pub fn input(&self, text: &str) -> Result<(), String> {
        let mut g = self.0.lock().unwrap();
        let w = g.as_mut().and_then(|s| s.stdin.as_mut()).ok_or("O login já terminou.")?;
        writeln!(w, "{}", text.trim()).and_then(|_| w.flush()).map_err(|e| e.to_string())
    }
}

/// Começa o login (o CLI abre o navegador). `emit(texto, terminou, deu_certo)`.
pub fn login(logins: Arc<Logins>, kind: &str, console: bool, emit: impl Fn(String, bool, bool) + Send + Sync + 'static) -> Result<(), String> {
    let args: Vec<&str> = match kind {
        "claude" if console => vec!["auth", "login", "--console"],
        "claude" => vec!["auth", "login"],
        "codex" => vec!["login"],
        "ollama" => vec!["signin"],
        _ => return Err("O Orbia não faz login desta IA.".into()),
    };
    let bin = tools::find(kind).ok_or_else(|| format!("Não achei o comando `{kind}` neste PC."))?;
    logins.cancel();
    let mut child = tools::command(&bin)
        .args(&args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    let readers = [child.stdout.take().map(|r| Box::new(r) as Box<dyn Read + Send>), child.stderr.take().map(|r| Box::new(r) as Box<dyn Read + Send>)];
    let stdin = child.stdin.take();
    *logins.0.lock().unwrap() = Some(Session { child, stdin });
    let emit = Arc::new(emit);
    // A saída sai em pedaços (o "cole o código aqui >" não termina em quebra de linha).
    let threads: Vec<_> = readers
        .into_iter()
        .flatten()
        .map(|mut r| {
            let emit = emit.clone();
            std::thread::spawn(move || {
                let mut buf = [0u8; 4096];
                while let Ok(n) = r.read(&mut buf) {
                    if n == 0 {
                        break;
                    }
                    emit(strip_ansi(&String::from_utf8_lossy(&buf[..n])), false, false);
                }
            })
        })
        .collect();
    std::thread::spawn(move || {
        for t in threads {
            let _ = t.join();
        }
        let status = logins.0.lock().unwrap().take().and_then(|mut s| s.child.wait().ok());
        emit(String::new(), true, status.is_some_and(|s| s.success()));
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn ansi_and_accounts() {
        let raw = "visit:\n\x1b]8;;https://claude.ai/oauth?x=1\x1b\\https://claude.ai/oauth?x=1\x1b]8;;\x1b\\\n\x1b[1mPaste\x1b[0m >";
        assert_eq!(strip_ansi(raw), "visit:\nhttps://claude.ai/oauth?x=1\nPaste >");
        assert_eq!(strip_ansi("a\x1b]0;título\x07b"), "ab");

        let a = claude_account(&json!({ "loggedIn": true, "authMethod": "claude.ai", "email": "a@b.c", "subscriptionType": "pro" }));
        assert!(a.logged_in && a.can_login);
        assert_eq!(a.facts, [("Conta".into(), "a@b.c".into()), ("Plano".into(), "Pro".into()), ("Forma de login".into(), "Assinatura do Claude".into())]);
        assert!(!claude_account(&json!({ "loggedIn": false })).logged_in);

        let home = std::env::temp_dir().join(format!("orbia-gem-{}", std::process::id()));
        std::fs::create_dir_all(home.join(".gemini")).unwrap();
        if std::env::var_os("GEMINI_API_KEY").is_none() {
            assert!(!gemini_account(&home).logged_in);
            std::fs::write(home.join(".gemini/oauth_creds.json"), "{}").unwrap();
            std::fs::write(home.join(".gemini/google_accounts.json"), r#"{"active":"x@gmail.com"}"#).unwrap();
            let g = gemini_account(&home);
            assert!(g.logged_in && !g.can_login);
            assert_eq!(g.facts[0].1, "x@gmail.com");
        }
        let _ = std::fs::remove_dir_all(&home);
        assert!(logout("gemini").is_err());
    }

    /// Lê o status real: `cargo test account_real -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn account_real() {
        for k in ["claude", "ollama", "gemini", "codex"] {
            match account(k) {
                Ok(a) => println!("{k}: logado={} {:?} nota={}", a.logged_in, a.facts.iter().map(|f| &f.0).collect::<Vec<_>>(), a.note),
                Err(e) => println!("{k}: {e}"),
            }
        }
    }
}
