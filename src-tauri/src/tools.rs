//! Acha as IAs instaladas e conversa com elas. Nunca passa texto do usuário por um shell.

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use crate::files::{self, FileRef};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

const OLLAMA: &str = "http://127.0.0.1:11434";

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Ai {
    pub id: String,
    pub kind: String, // ollama | claude | gemini | codex
    pub model: Option<String>,
    pub label: String,
    pub images: bool,
    /// Ollama: o modelo sabe "pensar" antes de responder (capacidade `thinking`).
    #[serde(default)]
    pub think: bool,
}

/// Níveis de esforço que cada ferramenta aceita. Vazio = não dá para escolher.
pub fn effort_levels(ai: &Ai) -> &'static [&'static str] {
    match ai.kind.as_str() {
        "claude" => &["low", "medium", "high", "xhigh", "max"],
        "codex" => &["low", "medium", "high", "xhigh"],
        "ollama" if ai.think && ai.model.as_deref().is_some_and(|m| m.starts_with("gpt-oss")) => &["off", "low", "medium", "high"],
        "ollama" if ai.think => &["off", "on"],
        _ => &[],
    }
}

/// Opções do Orbia para uma IA (guardadas em `opcoes.json`, nunca na ferramenta).
#[derive(Serialize, Deserialize, Clone, Default, Debug)]
pub struct AiOptions {
    /// Claude: modelo padrão para novas conversas.
    #[serde(default)]
    pub model: Option<String>,
    /// Esforço padrão para novas conversas (ver `effort_levels`).
    #[serde(default)]
    pub effort: Option<String>,
    /// Ollama: instrução de sistema. Claude: instrução extra (`--append-system-prompt`).
    #[serde(default)]
    pub system: String,
    #[serde(default)]
    pub temperature: Option<f64>,
    #[serde(default)]
    pub num_ctx: Option<u32>,
    // Opções avançadas do Ollama (`options` e campos de `/api/chat`). None = padrão do modelo.
    #[serde(default)]
    pub num_predict: Option<i32>,
    #[serde(default)]
    pub seed: Option<i64>,
    #[serde(default)]
    pub top_k: Option<u32>,
    #[serde(default)]
    pub top_p: Option<f64>,
    #[serde(default)]
    pub min_p: Option<f64>,
    #[serde(default)]
    pub repeat_penalty: Option<f64>,
    /// Quanto tempo o modelo fica na memória depois de responder: "0", "30m", "1h", "-1" (sempre).
    #[serde(default)]
    pub keep_alive: Option<String>,
    /// Pede a resposta em JSON (`format: "json"`).
    #[serde(default)]
    pub json: bool,
    /// Claude: modo de permissão padrão para novas conversas (ver `MODES`).
    #[serde(default)]
    pub mode: Option<String>,
    /// IAs locais: skills do Orbia sempre ativas neste modelo (vão nas instruções de sistema).
    #[serde(default)]
    pub skills: Vec<String>,
}

/// Modos de permissão do Claude Code que o Orbia oferece (`--permission-mode`).
pub const MODES: [&str; 4] = ["plan", "auto", "bypassPermissions", "acceptEdits"];

/// Alias (`opus`) ou nome completo (`claude-opus-4-8`) que pode ir no `--model`. Nunca começa com `-`, para não virar outra flag.
pub fn valid_model(m: &str) -> bool {
    m.len() <= 80 && m.starts_with(|c: char| c.is_ascii_alphanumeric()) && m.chars().all(|c| c.is_ascii_alphanumeric() || "-._:/@[]".contains(c))
}

/// `claude-opus-4-8` → `Opus 4.8`.
fn model_name(id: &str) -> String {
    let mut parts = id.strip_prefix("claude-").unwrap_or(id).split('-');
    let family = parts.next().unwrap_or("");
    let version: Vec<&str> = parts.take_while(|p| p.len() <= 2).collect();
    format!("{}{} {}", family[..family.len().min(1)].to_uppercase(), family.get(1..).unwrap_or(""), version.join(".")).trim().to_string()
}

/// Esforço configurado na própria ferramenta: o geral e o de cada modelo.
#[derive(Serialize, Default, Debug, PartialEq)]
pub struct ToolEffort {
    pub level: Option<String>,
    pub models: std::collections::HashMap<String, String>,
}

pub fn tool_effort(kind: &str, home: &Path) -> ToolEffort {
    match kind {
        "claude" => {
            let v: Value = std::fs::read_to_string(home.join(".claude").join("settings.json"))
                .ok()
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default();
            let models = v["modelSettings"]
                .as_object()
                .map(|o| o.iter().filter_map(|(k, m)| Some((k.clone(), m["effortLevel"].as_str()?.to_string()))).collect())
                .unwrap_or_default();
            ToolEffort { level: v["effortLevel"].as_str().map(String::from), models }
        }
        "codex" => {
            let level = std::fs::read_to_string(home.join(".codex").join("config.toml")).ok().and_then(|t| {
                t.lines().take_while(|l| !l.trim_start().starts_with('[')).find_map(|l| {
                    let (k, v) = l.split_once('=')?;
                    (k.trim() == "model_reasoning_effort").then(|| v.trim().trim_matches('"').to_string())
                })
            });
            ToolEffort { level, ..Default::default() }
        }
        _ => ToolEffort::default(),
    }
}

impl AiOptions {
    pub fn validate(mut self) -> Result<Self, String> {
        self.model = self.model.filter(|m| valid_model(m));
        if self.effort.as_deref().is_some_and(|e| !["low", "medium", "high", "xhigh", "max", "on", "off"].contains(&e)) {
            self.effort = None;
        }
        if self.system.len() > 20_000 {
            return Err("A instrução passou de 20 mil caracteres.".into());
        }
        self.temperature = self.temperature.map(|t| t.clamp(0.0, 2.0));
        self.num_ctx = self.num_ctx.filter(|n| (1024..=262_144).contains(n));
        self.num_predict = self.num_predict.filter(|n| *n == -1 || (1..=131_072).contains(n));
        self.top_k = self.top_k.filter(|n| (1..=1000).contains(n));
        self.top_p = self.top_p.map(|v| v.clamp(0.0, 1.0));
        self.min_p = self.min_p.map(|v| v.clamp(0.0, 1.0));
        self.repeat_penalty = self.repeat_penalty.map(|v| v.clamp(0.0, 3.0));
        self.keep_alive = self.keep_alive.filter(|k| ["0", "5m", "30m", "1h", "-1"].contains(&k.as_str()));
        self.mode = self.mode.filter(|m| MODES.contains(&m.as_str()));
        self.skills.retain(|n| !n.is_empty() && n.len() <= 64);
        self.skills.dedup();
        Ok(self)
    }
}

#[derive(Serialize)]
pub struct Scan {
    pub ais: Vec<Ai>,
    pub ollama_installed: bool,
}

#[derive(Serialize, Deserialize, Clone, Default)]
pub struct Msg {
    pub role: String, // user | assistant
    pub text: String,
    #[serde(default)]
    pub images: Vec<String>,
    #[serde(default)]
    pub error: bool,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub thinking: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<FileRef>,
    /// Perguntas que o Claude fez no meio da resposta (AskUserQuestion) e o que o usuário escolheu.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub asks: Vec<Ask>,
    /// IAs locais: skill do Orbia chamada com `/nome` nesta mensagem (cópia do texto, para o histórico não mudar).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skill: Option<SkillUse>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct SkillUse {
    pub name: String,
    pub content: String,
}

/// O que o Ollama recebe de uma mensagem: o texto, a skill chamada e os arquivos anexados.
fn ollama_content(m: &Msg, workdir: &Path) -> String {
    let mut text = m.text.clone();
    if let Some(sk) = &m.skill {
        let rest = m.text.trim_start().strip_prefix(&format!("/{}", sk.name)).unwrap_or(&m.text).trim();
        text = format!("Siga as instruções da skill “{}” para atender ao pedido.\n\n<skill>\n{}\n</skill>\n\nPedido: {}", sk.name, sk.content, if rest.is_empty() { "(sem texto; aplique a skill)" } else { rest });
    }
    text + &files::prompt(workdir, &m.files, false)
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Ask {
    /// Posição na resposta (em unidades UTF-16, como `length` no JavaScript) onde a pergunta apareceu.
    pub at: usize,
    pub request: String,
    pub input: Value,
    /// Pergunta → resposta. `None` enquanto espera; `{}` quando o usuário pulou.
    pub answers: Option<Value>,
}

/// Processo em andamento; `stop()` o interrompe.
#[derive(Default)]
pub struct Running {
    pub stop: AtomicBool,
    pub child: Mutex<Option<Child>>,
    /// Entrada do Claude, aberta enquanto ele pode fazer perguntas.
    pub stdin: Mutex<Option<ChildStdin>>,
    pub asks: Mutex<Vec<Ask>>,
}

impl Running {
    pub fn stop(&self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(c) = self.child.lock().unwrap().as_mut() {
            let _ = c.kill();
        }
    }

    /// Manda uma linha JSON ao Claude (resposta a um pedido de permissão).
    pub fn reply(&self, v: &Value) -> Result<(), String> {
        let mut g = self.stdin.lock().unwrap();
        let w = g.as_mut().ok_or("A IA já terminou de responder.")?;
        writeln!(w, "{v}").and_then(|_| w.flush()).map_err(|e| e.to_string())
    }
}

/// Resposta a um `can_use_tool` do Claude.
pub fn permission(request: &str, response: Value) -> Value {
    json!({ "type": "control_response", "response": { "subtype": "success", "request_id": request, "response": response } })
}

pub enum Out {
    Text(String),
    /// Raciocínio do modelo antes da resposta (Ollama com `think`, Claude com thinking).
    Thinking(String),
    Session(String),
    /// O Claude Code trocou o modelo da sessão (os filtros do anterior recusaram a mensagem).
    Model(String),
    Error(String),
    /// O Claude quer perguntar algo ao usuário (AskUserQuestion).
    Ask { request: String, input: Value },
    /// Linha a devolver ao Claude na hora (recusa de permissão).
    Reply(Value),
    /// O Claude terminou o turno: fecha a entrada para ele sair.
    End,
}

// ---------- localizar binários ----------

fn search_dirs() -> &'static Vec<PathBuf> {
    static DIRS: OnceLock<Vec<PathBuf>> = OnceLock::new();
    DIRS.get_or_init(|| {
        let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
            .map(|p| std::env::split_paths(&p).collect())
            .unwrap_or_default();
        let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from);
        if cfg!(windows) {
            if let Some(l) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from) {
                dirs.push(l.join("Programs").join("Ollama"));
            }
            if let Some(a) = std::env::var_os("APPDATA").map(PathBuf::from) {
                dirs.push(a.join("npm"));
            }
            if let Some(h) = &home {
                dirs.push(h.join(".local").join("bin"));
            }
        } else {
            // Um AppImage aberto pelo menu não herda o PATH do .bashrc.
            if let Ok(o) = Command::new("bash").args(["-lc", "echo $PATH"]).stdin(Stdio::null()).output() {
                let s = String::from_utf8_lossy(&o.stdout);
                if let Some(line) = s.lines().last() {
                    dirs.extend(std::env::split_paths(line));
                }
            }
            if let Some(h) = &home {
                for d in [".local/bin", ".npm-global/bin", ".bun/bin", ".volta/bin", ".cargo/bin"] {
                    dirs.push(h.join(d));
                }
                if let Ok(rd) = std::fs::read_dir(h.join(".nvm/versions/node")) {
                    let mut v: Vec<PathBuf> = rd.flatten().map(|e| e.path().join("bin")).collect();
                    v.sort();
                    v.reverse(); // versão mais nova primeiro
                    dirs.extend(v);
                }
            }
            dirs.push("/usr/local/bin".into());
            dirs.push("/opt/homebrew/bin".into());
        }
        let mut seen = std::collections::HashSet::new();
        dirs.retain(|d| seen.insert(d.clone()));
        dirs
    })
}

pub fn find(name: &str) -> Option<PathBuf> {
    let exts: &[&str] = if cfg!(windows) { &[".exe", ".cmd"] } else { &[""] };
    search_dirs()
        .iter()
        .flat_map(|d| exts.iter().map(move |e| d.join(format!("{name}{e}"))))
        .find(|p| p.is_file())
}

/// Script JS que um shim `.cmd` do npm chama (`"%dp0%\node_modules\...\cli.js"`).
fn cmd_shim_script(cmd: &str) -> Option<String> {
    for marker in ["%dp0%\\", "%~dp0\\"] {
        for (i, _) in cmd.match_indices(marker) {
            let rest = &cmd[i + marker.len()..];
            let end = rest.find('"').unwrap_or(rest.len());
            let s = &rest[..end];
            if s.ends_with(".js") || s.ends_with(".mjs") || s.ends_with(".cjs") {
                return Some(s.to_string());
            }
        }
    }
    None
}

/// Comando pronto para rodar o binário, sem shell. No Windows, `.cmd` vira `node <script>`.
pub fn command(bin: &Path) -> Command {
    #[cfg_attr(not(windows), allow(unused_mut))]
    let mut cmd = if bin.extension().is_some_and(|e| e.eq_ignore_ascii_case("cmd")) {
        let dir = bin.parent().unwrap_or(Path::new("."));
        let script = std::fs::read_to_string(bin).ok().and_then(|s| cmd_shim_script(&s));
        let node = [dir.join("node.exe")].into_iter().find(|p| p.is_file()).or_else(|| find("node"));
        match (script, node) {
            (Some(s), Some(n)) => {
                let mut c = Command::new(n);
                c.arg(dir.join(s.replace('\\', std::path::MAIN_SEPARATOR_STR)));
                c
            }
            _ => Command::new(bin), // sem script reconhecível: tenta direto
        }
    } else {
        Command::new(bin)
    };
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd
}

// ---------- varredura ----------

fn http_get(path: &str) -> Option<Value> {
    let r = ureq::get(&format!("{OLLAMA}{path}")).timeout(Duration::from_secs(2)).call().ok()?;
    serde_json::from_str(&r.into_string().ok()?).ok()
}

pub fn scan() -> Scan {
    let mut ais = Vec::new();
    let ollama_bin = find("ollama");
    let mut tags = http_get("/api/tags");
    if tags.is_none() {
        if let Some(bin) = &ollama_bin {
            let _ = command(bin)
                .arg("serve")
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn();
            for _ in 0..16 {
                std::thread::sleep(Duration::from_millis(500));
                tags = http_get("/api/tags");
                if tags.is_some() {
                    break;
                }
            }
        }
    }
    let models = tags.as_ref().and_then(|t| t["models"].as_array().cloned()).unwrap_or_default();
    for m in &models {
        let Some(name) = m["name"].as_str() else { continue };
        let caps = ureq::post(&format!("{OLLAMA}/api/show"))
            .timeout(Duration::from_secs(3))
            .send_string(&json!({ "model": name }).to_string())
            .ok()
            .and_then(|r| r.into_string().ok())
            .and_then(|s| serde_json::from_str::<Value>(&s).ok())
            .and_then(|v| v["capabilities"].as_array().cloned())
            .unwrap_or_default();
        let has = |c: &str| caps.iter().any(|x| x == c);
        ais.push(Ai {
            id: format!("ollama:{name}"),
            kind: "ollama".into(),
            model: Some(name.into()),
            label: name.trim_end_matches(":latest").into(),
            images: has("vision"),
            think: has("thinking"),
        });
    }
    for (kind, label) in [("claude", "Claude"), ("gemini", "Gemini"), ("codex", "Codex")] {
        if find(kind).is_some() {
            ais.push(Ai { id: kind.into(), kind: kind.into(), model: None, label: label.into(), images: true, think: false });
        }
    }
    Scan { ais, ollama_installed: ollama_bin.is_some() || tags.is_some() }
}

// ---------- área de transferência ----------

/// Imagem copiada (print, imagem de outro app) como data URL PNG. O WebKitGTK nem sempre
/// entrega a imagem no evento de colar, então a tela pede aqui.
pub fn clipboard_png() -> Option<String> {
    let img = arboard::Clipboard::new().ok()?.get_image().ok()?;
    let mut buf = Vec::new();
    let mut enc = png::Encoder::new(&mut buf, img.width as u32, img.height as u32);
    enc.set_color(png::ColorType::Rgba);
    enc.set_depth(png::BitDepth::Eight);
    enc.write_header().ok()?.write_image_data(&img.bytes).ok()?;
    Some(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(buf)))
}

// ---------- comandos com / do Claude Code ----------

#[derive(Serialize, Debug)]
pub struct SlashCmd {
    pub name: String,
    pub description: String,
    pub skill: bool,
}

/// Uma linha de uso do plano, como o `/cost` mostra: "Current session: 51% used · resets Nov 25, 6pm (…)".
#[derive(Serialize, Debug, PartialEq)]
pub struct Usage {
    pub label: String,
    pub percent: u32,
    pub resets: String,
}

pub fn parse_usage(text: &str) -> Vec<Usage> {
    text.lines()
        .filter_map(|l| {
            let (label, rest) = l.trim().split_once(':')?;
            let (pct, rest) = rest.split_once("% used")?;
            let resets = rest.split_once("resets ").map(|(_, r)| r.split(" (").next().unwrap_or(r).trim().to_string()).unwrap_or_default();
            Some(Usage { label: label.trim().into(), percent: pct.trim().parse().ok()?, resets })
        })
        .collect()
}

#[derive(Serialize, Debug, Default)]
pub struct ClaudeInfo {
    pub commands: Vec<SlashCmd>,
    /// Modelo configurado no Claude Code (`~/.claude/settings.json` ou o padrão da conta).
    pub model: Option<String>,
    pub user_skills: Vec<crate::settings::UserSkill>,
    pub plugins: Vec<crate::settings::Plugin>,
    pub mcps: Vec<crate::settings::Mcp>,
    pub usage: Vec<Usage>,
}

/// Pede ao Claude Code a lista de comandos e skills. Manda `/cost`, que roda local e não gasta nada;
/// a lista vem na linha `init` do stream.
/// Roda `/cost` no Claude Code (local, não gasta nada). Devolve a linha `init` e o texto do resultado.
fn claude_cost(workdir: &Path) -> (Option<Value>, String) {
    let Some(bin) = find("claude") else { return (None, String::new()) };
    let Ok(mut child) = command(&bin)
        .args(["-p", "--output-format", "stream-json", "--verbose", "--no-session-persistence"])
        .current_dir(workdir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
    else {
        return (None, String::new());
    };
    if let Some(mut i) = child.stdin.take() {
        let _ = i.write_all(b"/cost");
    }
    let (mut init, mut result) = (None, String::new());
    for v in BufReader::new(child.stdout.take().unwrap()).lines().map_while(Result::ok).filter_map(|l| serde_json::from_str::<Value>(&l).ok()) {
        if v["subtype"] == "init" {
            init = Some(v);
        } else if v["type"] == "result" {
            result = v["result"].as_str().unwrap_or("").to_string();
            break;
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    (init, result)
}

pub fn claude_usage(workdir: &Path) -> Vec<Usage> {
    parse_usage(&claude_cost(workdir).1)
}

pub fn claude_commands(workdir: &Path) -> ClaudeInfo {
    let (init, result) = claude_cost(workdir);
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from).unwrap_or_default();
    init.map(|v| ClaudeInfo {
        commands: slash_list(&v, &home),
        model: v["model"].as_str().map(String::from),
        user_skills: crate::settings::user_skills(&crate::settings::claude_skills(&home)),
        plugins: crate::settings::plugins(&home, &v),
        mcps: crate::settings::mcps(&v),
        usage: parse_usage(&result),
    })
    .unwrap_or_default()
}

/// Skills e comandos de plugin, com a descrição do próprio arquivo. Dos comandos internos,
/// só os que fazem sentido fora do terminal.
fn slash_list(init: &Value, home: &Path) -> Vec<SlashCmd> {
    const BUILTIN: [(&str, &str); 3] = [
        ("compact", "Resume a conversa até aqui para liberar espaço no contexto"),
        ("context", "Mostra quanto do contexto da conversa já está em uso"),
        ("usage", "Mostra o uso do seu plano"),
    ];
    let strs = |k: &str| -> Vec<String> {
        init[k].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default()
    };
    let skills = strs("skills");
    let terminal = strs("terminal_slash_commands");
    let plugins: std::collections::HashMap<&str, PathBuf> = init["plugins"]
        .as_array()
        .map(|a| a.iter().filter_map(|p| Some((p["name"].as_str()?, PathBuf::from(p["path"].as_str()?)))).collect())
        .unwrap_or_default();
    strs("slash_commands")
        .into_iter()
        .filter(|n| !terminal.contains(n) && !n.starts_with('_'))
        .filter_map(|name| {
            let files = match name.split_once(':') {
                Some((p, s)) => plugins
                    .get(p)
                    .map(|d| vec![d.join("skills").join(s).join("SKILL.md"), d.join("commands").join(format!("{s}.md"))])
                    .unwrap_or_default(),
                None => vec![
                    home.join(".claude").join("skills").join(&name).join("SKILL.md"),
                    home.join(".claude").join("commands").join(format!("{name}.md")),
                ],
            };
            let found = files.iter().find_map(|f| std::fs::read_to_string(f).ok()).map(|s| description(&s));
            let builtin = BUILTIN.iter().find(|(b, _)| *b == name).map(|(_, d)| d.to_string());
            let description = found.or(builtin.clone()).unwrap_or_default();
            let skill = skills.contains(&name);
            (skill || !description.is_empty()).then_some(SlashCmd { name, description, skill })
        })
        .collect()
}

/// `description:` do frontmatter YAML, em uma linha ou em bloco (`>` / `|`).
pub fn description(md: &str) -> String {
    let Some((fm, _)) = md.trim_start().strip_prefix("---").and_then(|r| r.split_once("\n---")) else {
        return String::new();
    };
    let mut it = fm.lines();
    while let Some(l) = it.next() {
        if let Some(v) = l.strip_prefix("description:") {
            let v = v.trim();
            let text = if v.is_empty() || v.starts_with(['>', '|']) {
                it.by_ref().take_while(|l| l.starts_with([' ', '\t'])).map(str::trim).collect::<Vec<_>>().join(" ")
            } else {
                v.to_string()
            };
            return text.trim_matches(['"', '\'']).to_string();
        }
    }
    String::new()
}

/// Corpo do `POST /api/chat` com as opções do Orbia para o modelo.
fn ollama_body(ai: &Ai, messages: Vec<Value>, effort: Option<&str>, o: &AiOptions) -> Value {
    let mut options = serde_json::Map::new();
    let mut put = |k: &str, v: Option<Value>| {
        if let Some(v) = v {
            options.insert(k.into(), v);
        }
    };
    put("temperature", o.temperature.map(|v| json!(v)));
    put("num_ctx", o.num_ctx.map(|v| json!(v)));
    put("num_predict", o.num_predict.map(|v| json!(v)));
    put("seed", o.seed.map(|v| json!(v)));
    put("top_k", o.top_k.map(|v| json!(v)));
    put("top_p", o.top_p.map(|v| json!(v)));
    put("min_p", o.min_p.map(|v| json!(v)));
    put("repeat_penalty", o.repeat_penalty.map(|v| json!(v)));
    let mut body = json!({ "model": ai.model, "messages": messages, "stream": true, "options": options });
    match effort {
        Some("off") => body["think"] = json!(false),
        Some("on") => body["think"] = json!(true),
        Some(level) => body["think"] = json!(level),
        None => {}
    }
    if let Some(k) = &o.keep_alive {
        // Números viram segundos ("0" descarrega na hora, "-1" nunca descarrega); o resto é duração.
        body["keep_alive"] = k.parse::<i64>().map(|n| json!(n)).unwrap_or_else(|_| json!(k));
    }
    if o.json {
        body["format"] = json!("json");
    }
    body
}

// ---------- detalhes de um modelo do Ollama ----------

#[derive(Serialize, Default)]
pub struct OllamaInfo {
    pub family: String,
    pub parameters: String,
    pub quantization: String,
    pub context: Option<u64>,
    pub capabilities: Vec<String>,
    pub size: Option<u64>,
}

pub fn ollama_info(model: &str) -> OllamaInfo {
    let show = ureq::post(&format!("{OLLAMA}/api/show"))
        .timeout(Duration::from_secs(4))
        .send_string(&json!({ "model": model }).to_string())
        .ok()
        .and_then(|r| r.into_string().ok())
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .unwrap_or(Value::Null);
    let d = &show["details"];
    let s = |v: &Value| v.as_str().unwrap_or("").to_string();
    let size = http_get("/api/tags")
        .and_then(|t| t["models"].as_array()?.iter().find(|m| m["name"] == model)?["size"].as_u64());
    OllamaInfo {
        family: s(&d["family"]),
        parameters: s(&d["parameter_size"]),
        quantization: s(&d["quantization_level"]),
        context: show["model_info"]
            .as_object()
            .and_then(|o| o.iter().find(|(k, _)| k.ends_with(".context_length")).and_then(|(_, v)| v.as_u64())),
        capabilities: show["capabilities"].as_array().map(|a| a.iter().filter_map(|c| c.as_str().map(String::from)).collect()).unwrap_or_default(),
        size,
    }
}

// ---------- conversar ----------

/// Roda um turno. `history` não inclui a mensagem nova; `images` já estão em `workdir`.
pub fn run(
    ai: &Ai,
    workdir: &Path,
    history: &[Msg],
    turn: &Msg,
    session: Option<&str>,
    model: Option<&str>,
    effort: Option<&str>,
    mode: Option<&str>,
    opts: &AiOptions,
    running: &Running,
    out: &mut dyn FnMut(Out),
) {
    let effort = effort.filter(|e| effort_levels(ai).contains(e));
    if ai.kind == "ollama" {
        return ollama(ai, workdir, history, turn, effort, opts, running, out);
    }
    let Some(bin) = find(&ai.kind) else {
        return out(Out::Error(format!("Não achei o comando `{}` neste PC. Clique em procurar de novo.", ai.kind)));
    };
    let mut cmd = command(&bin);
    let (text, images) = (turn.text.as_str(), &turn.images);
    let mut prompt = text.to_string();
    match ai.kind.as_str() {
        "claude" => {
            // Entrada em stream-json + permissões por stdio: o Orbia recebe as perguntas (AskUserQuestion).
            cmd.args(["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages"]);
            cmd.args(["--permission-prompt-tool", "stdio"]);
            // Mensagem recusada pelos filtros do modelo (ex.: segurança) segue no modelo reserva. Com "perguntar
            // sempre" no settings.json do usuário, o modo `-p` não tem onde perguntar e devolveria só o erro.
            cmd.args(["--settings", r#"{"switchModelsOnFlag":true}"#]);
            match mode.filter(|m| MODES.contains(m)) {
                // A flag documentada; o `--permission-mode bypassPermissions` pode exigir confirmação no terminal.
                Some("bypassPermissions") => {
                    cmd.arg("--dangerously-skip-permissions");
                }
                Some(m) => {
                    cmd.args(["--permission-mode", m]);
                }
                None => {}
            }
            if let Some(s) = session {
                cmd.args(["--resume", s]);
            }
            if let Some(m) = model {
                cmd.args(["--model", m]);
            }
            if let Some(e) = effort {
                cmd.args(["--effort", e]);
            }
            if !opts.system.trim().is_empty() {
                cmd.args(["--append-system-prompt", opts.system.trim()]);
            }
            if !images.is_empty() {
                prompt.push_str("\n\nImagens anexadas nesta pasta (leia os arquivos): ");
                prompt.push_str(&images.join(", "));
            }
        }
        "gemini" => {
            cmd.args(["--output-format", "stream-json"]);
            // ponytail: contexto pelas últimas mensagens; trocar por retomada de sessão quando todas as versões tiverem.
            prompt = with_history(history, text);
            for i in images {
                prompt.push_str(&format!(" @{i}"));
            }
        }
        "codex" => {
            cmd.args(["exec", "--json", "--skip-git-repo-check", "-s", "read-only"]);
            for i in images {
                cmd.args(["-i", i]);
            }
            if let Some(e) = effort {
                cmd.args(["-c", &format!("model_reasoning_effort={e}")]);
            }
            if let Some(s) = session {
                cmd.args(["resume", s]);
            }
            cmd.arg("-");
        }
        _ => return out(Out::Error("IA desconhecida.".into())),
    }
    prompt.push_str(&files::prompt(workdir, &turn.files, true));
    if ai.kind == "claude" {
        prompt = json!({ "type": "user", "message": { "role": "user", "content": prompt }, "parent_tool_use_id": null, "session_id": "" }).to_string() + "\n";
    }
    cmd.current_dir(workdir).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => return out(Out::Error(format!("Não consegui iniciar `{}`: {e}", bin.display()))),
    };
    let mut stdin = child.stdin.take().unwrap();
    let stdout = child.stdout.take().unwrap();
    let mut stderr = child.stderr.take().unwrap();
    *running.child.lock().unwrap() = Some(child);
    if running.stop.load(Ordering::SeqCst) {
        running.stop();
    }
    if ai.kind == "claude" {
        // O Claude lê a entrada o tempo todo; ela fica aberta para as respostas às perguntas.
        let _ = stdin.write_all(prompt.as_bytes()).and_then(|_| stdin.flush());
        *running.stdin.lock().unwrap() = Some(stdin);
    } else {
        std::thread::spawn(move || {
            let _ = stdin.write_all(prompt.as_bytes());
        });
    }
    let err_thread = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = stderr.read_to_string(&mut s);
        s
    });

    let mut got_text = false;
    let mut failed = false;
    for line in BufReader::new(stdout).lines() {
        let Ok(line) = line else { break };
        for o in parse_line(&ai.kind, &line, got_text) {
            match &o {
                Out::Text(t) if !t.is_empty() => got_text = true,
                Out::Error(_) => failed = true,
                Out::Reply(v) => {
                    let _ = running.reply(v);
                    continue;
                }
                Out::End => {
                    running.stdin.lock().unwrap().take();
                    continue;
                }
                _ => {}
            }
            out(o);
        }
    }
    running.stdin.lock().unwrap().take();
    let status = running.child.lock().unwrap().take().and_then(|mut c| c.wait().ok());
    let stderr = err_thread.join().unwrap_or_default();
    if running.stop.load(Ordering::SeqCst) {
        return;
    }
    if !status.is_some_and(|s| s.success()) && !failed {
        let msg = stderr.trim();
        let msg = if msg.is_empty() { "A ferramenta encerrou com erro e não disse o motivo." } else { tail(msg, 3000) };
        out(Out::Error(msg.to_string()));
    } else if !got_text && !failed {
        let msg = stderr.trim();
        if !msg.is_empty() {
            out(Out::Error(tail(msg, 3000).to_string()));
        }
    }
}

fn tail(s: &str, n: usize) -> &str {
    let mut i = s.len().saturating_sub(n);
    while !s.is_char_boundary(i) {
        i += 1;
    }
    &s[i..]
}

fn with_history(history: &[Msg], text: &str) -> String {
    let recent: Vec<&Msg> = history.iter().filter(|m| !m.error).rev().take(10).collect();
    if recent.is_empty() {
        return text.to_string();
    }
    let mut s = String::from("Conversa até agora:\n\n");
    for m in recent.into_iter().rev() {
        let who = if m.role == "user" { "Usuário" } else { "Você" };
        s.push_str(&format!("{who}: {}\n\n", tail(&m.text, 4000)));
    }
    s.push_str(&format!("Nova mensagem do usuário:\n{text}"));
    s
}

/// Traduz uma linha de saída de um CLI em eventos. Linha que não é JSON vira texto.
fn parse_line(kind: &str, line: &str, has_text: bool) -> Vec<Out> {
    let line = line.trim();
    if line.is_empty() {
        return vec![];
    }
    let Ok(v) = serde_json::from_str::<Value>(line) else {
        return vec![Out::Text(format!("{line}\n"))];
    };
    let s = |p: &str| v.pointer(p).and_then(Value::as_str).map(str::to_string);
    let sep = |t: String| if has_text { format!("\n\n{t}") } else { t };
    let mut out = vec![];
    match kind {
        "claude" => match s("/type").as_deref() {
            Some("system") if s("/subtype").as_deref() == Some("init") => out.extend(s("/session_id").map(Out::Session)),
            Some("system") if s("/subtype").as_deref() == Some("model_refusal_fallback") && s("/scope").as_deref() == Some("session") => {
                if let (Some(from), Some(to)) = (s("/original_model"), s("/fallback_model")) {
                    out.push(Out::Text(sep(format!("> Os filtros do {} recusaram esta mensagem. A conversa continua no {}.\n\n", model_name(&from), model_name(&to)))));
                    out.push(Out::Model(to));
                }
            }
            Some("stream_event") => match s("/event/type").as_deref() {
                Some("content_block_start") if s("/event/content_block/type").as_deref() == Some("text") && has_text => {
                    out.push(Out::Text("\n\n".into()))
                }
                Some("content_block_delta") => {
                    out.extend(s("/event/delta/text").map(Out::Text));
                    out.extend(s("/event/delta/thinking").map(Out::Thinking));
                }
                _ => {}
            },
            Some("result") => {
                if v["is_error"].as_bool() == Some(true) {
                    out.push(Out::Error(s("/result").unwrap_or_else(|| "Erro no Claude Code.".into())));
                } else if !has_text {
                    out.extend(s("/result").map(Out::Text));
                }
                out.push(Out::End);
            }
            Some("control_request") => {
                let id = s("/request_id").unwrap_or_default();
                let tool = s("/request/tool_name").unwrap_or_default();
                out.push(match s("/request/subtype").as_deref() {
                    // Perguntas e o plano pronto (modo Planejar) vão para a tela.
                    Some("can_use_tool") if tool == "AskUserQuestion" || tool == "ExitPlanMode" => {
                        Out::Ask { request: id, input: v["request"]["input"].clone() }
                    }
                    // Igual ao modo padrão do `claude -p`: o que pediria aprovação é recusado.
                    Some("can_use_tool") => Out::Reply(permission(&id, json!({
                        "behavior": "deny",
                        "message": format!("O Orbia não aprova ações que pedem permissão ({tool}). Siga sem essa ferramenta ou explique ao usuário como fazer."),
                    }))),
                    _ => Out::Reply(json!({ "type": "control_response", "response": { "subtype": "error", "request_id": id, "error": "O Orbia não atende este pedido." } })),
                });
            }
            _ => {}
        },
        "codex" => {
            if let Some(id) = s("/thread_id").or_else(|| s("/msg/session_id")) {
                out.push(Out::Session(id));
            }
            match (s("/type").as_deref(), s("/item/type").as_deref(), s("/msg/type").as_deref()) {
                (Some("item.completed"), Some("agent_message"), _) => out.extend(s("/item/text").map(sep).map(Out::Text)),
                (_, _, Some("agent_message")) => out.extend(s("/msg/message").map(sep).map(Out::Text)),
                (Some("turn.failed"), ..) => out.push(Out::Error(s("/error/message").unwrap_or_else(|| line.into()))),
                (Some("error"), ..) => out.push(Out::Error(s("/message").unwrap_or_else(|| line.into()))),
                (_, _, Some("error")) => out.push(Out::Error(s("/msg/message").unwrap_or_else(|| line.into()))),
                _ => {}
            }
        }
        "gemini" => match s("/type").as_deref() {
            Some("init") => out.extend(s("/session_id").map(Out::Session)),
            Some("message") if s("/role").as_deref() == Some("assistant") => out.extend(s("/content").map(Out::Text)),
            Some("error") => out.push(Out::Error(s("/message").unwrap_or_else(|| line.into()))),
            Some("result") if s("/status").as_deref() == Some("error") => {
                out.push(Out::Error(s("/error/message").unwrap_or_else(|| line.into())))
            }
            _ => {}
        },
        _ => {}
    }
    out
}

#[allow(clippy::too_many_arguments)]
fn ollama(
    ai: &Ai,
    workdir: &Path,
    history: &[Msg],
    turn: &Msg,
    effort: Option<&str>,
    opts: &AiOptions,
    running: &Running,
    out: &mut dyn FnMut(Out),
) {
    let b64 = |names: &[String]| -> Vec<String> {
        names
            .iter()
            .filter_map(|n| std::fs::read(workdir.join(n)).ok())
            .map(|b| base64::engine::general_purpose::STANDARD.encode(b))
            .collect()
    };
    let mut messages: Vec<Value> = Vec::new();
    if !opts.system.trim().is_empty() {
        messages.push(json!({ "role": "system", "content": opts.system.trim() }));
    }
    messages.extend(history
        .iter()
        .filter(|m| !m.error)
        .chain([turn])
        .map(|m| json!({ "role": m.role, "content": ollama_content(m, workdir), "images": b64(&m.images) })));
    let body = ollama_body(ai, messages, effort, opts).to_string();
    let resp = match ureq::post(&format!("{OLLAMA}/api/chat")).send_string(&body) {
        Ok(r) => r,
        Err(ureq::Error::Status(_, r)) => {
            let s = r.into_string().unwrap_or_default();
            let msg = serde_json::from_str::<Value>(&s).ok().and_then(|v| v["error"].as_str().map(String::from)).unwrap_or(s);
            return out(Out::Error(msg));
        }
        Err(e) => return out(Out::Error(format!("O Ollama não respondeu: {e}"))),
    };
    for line in BufReader::new(resp.into_reader()).lines() {
        if running.stop.load(Ordering::SeqCst) {
            return;
        }
        let Ok(line) = line else { break };
        let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
        if let Some(e) = v["error"].as_str() {
            return out(Out::Error(e.into()));
        }
        if let Some(t) = v["message"]["thinking"].as_str().filter(|t| !t.is_empty()) {
            out(Out::Thinking(t.into()));
        }
        if let Some(t) = v["message"]["content"].as_str().filter(|t| !t.is_empty()) {
            out(Out::Text(t.into()));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn texts(o: Vec<Out>) -> Vec<String> {
        o.into_iter()
            .map(|x| match x {
                Out::Text(t) => format!("T:{t}"),
                Out::Session(s) => format!("S:{s}"),
                Out::Model(m) => format!("M:{m}"),
                Out::Thinking(t) => format!("P:{t}"),
                Out::Error(e) => format!("E:{e}"),
                Out::Ask { request, input } => format!("A:{request}:{}", input["questions"][0]["question"].as_str().unwrap_or("")),
                Out::Reply(v) => format!("R:{}", v["response"]["response"]["behavior"].as_str().or(v["response"]["subtype"].as_str()).unwrap_or("")),
                Out::End => "END".into(),
            })
            .collect()
    }

    #[test]
    fn skill_in_ollama_message() {
        let m = Msg { role: "user".into(), text: "/resumir este texto".into(), skill: Some(SkillUse { name: "resumir".into(), content: "Seja breve.".into() }), ..Default::default() };
        let c = ollama_content(&m, Path::new("/nao-existe"));
        assert!(c.contains("<skill>\nSeja breve.\n</skill>") && c.ends_with("Pedido: este texto"), "{c}");
        let plain = Msg { role: "user".into(), text: "oi".into(), ..Default::default() };
        assert_eq!(ollama_content(&plain, Path::new("/nao-existe")), "oi");
    }

    #[test]
    fn tool_effort_files() {
        let home = std::env::temp_dir().join(format!("orbia-eff-{}", std::process::id()));
        std::fs::create_dir_all(home.join(".claude")).unwrap();
        std::fs::create_dir_all(home.join(".codex")).unwrap();
        std::fs::write(home.join(".claude/settings.json"), r#"{"modelSettings":{"claude-opus-5-5":{"effortLevel":"high"}}}"#).unwrap();
        std::fs::write(home.join(".codex/config.toml"), "model = \"x\"\nmodel_reasoning_effort = \"medium\"\n[profiles.a]\nmodel_reasoning_effort = \"low\"\n").unwrap();
        let c = tool_effort("claude", &home);
        assert_eq!((c.level, c.models.get("claude-opus-5-5").map(String::as_str)), (None, Some("high")));
        assert_eq!(tool_effort("codex", &home).level.as_deref(), Some("medium"));
        assert_eq!(tool_effort("ollama", &home), ToolEffort::default());
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn claude_lines() {
        assert_eq!(texts(parse_line("claude", r#"{"type":"system","subtype":"init","session_id":"abc"}"#, false)), ["S:abc"]);
        assert_eq!(
            texts(parse_line("claude", r#"{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"oi"}}}"#, false)),
            ["T:oi"]
        );
        assert_eq!(texts(parse_line("claude", r#"{"type":"result","is_error":false,"result":"oi"}"#, true)), ["END"]);
        assert_eq!(texts(parse_line("claude", r#"{"type":"result","is_error":true,"result":"Not logged in"}"#, false)), ["E:Not logged in", "END"]);
        let ask = r#"{"type":"control_request","request_id":"r1","request":{"subtype":"can_use_tool","tool_name":"AskUserQuestion","input":{"questions":[{"question":"Qual cor?","options":[]}]}}}"#;
        assert_eq!(texts(parse_line("claude", ask, false)), ["A:r1:Qual cor?"]);
        let plan = r#"{"type":"control_request","request_id":"r4","request":{"subtype":"can_use_tool","tool_name":"ExitPlanMode","input":{"plan":"Plano"}}}"#;
        assert_eq!(texts(parse_line("claude", plan, false)), ["A:r4:"]);
        let bash = r#"{"type":"control_request","request_id":"r2","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{}}}"#;
        assert_eq!(texts(parse_line("claude", bash, false)), ["R:deny"]);
        let other = r#"{"type":"control_request","request_id":"r3","request":{"subtype":"hook_callback"}}"#;
        assert_eq!(texts(parse_line("claude", other, false)), ["R:error"]);
        assert_eq!(texts(parse_line("claude", r#"{"type":"assistant","message":{}}"#, false)), Vec::<String>::new());
        assert_eq!(
            texts(parse_line("claude", r#"{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"hmm"}}}"#, false)),
            ["P:hmm"]
        );
    }

    #[test]
    fn models_and_refusal_fallback() {
        for ok in ["fable", "claude-opus-4-8", "sonnet[1m]", "anthropic.claude-opus-5-5"] {
            assert!(valid_model(ok), "{ok}");
        }
        for bad in ["", "--dangerously-skip-permissions", "opus haiku", "opus\n"] {
            assert!(!valid_model(bad), "{bad}");
        }
        assert_eq!(model_name("claude-opus-4-8"), "Opus 4.8");
        assert_eq!(model_name("claude-haiku-4-5-20251001"), "Haiku 4.5");
        assert_eq!(model_name("claude-sonnet-5"), "Sonnet 5");
        let line = r#"{"type":"system","subtype":"model_refusal_fallback","scope":"session","original_model":"claude-opus-5-6","fallback_model":"claude-opus-4-8"}"#;
        assert_eq!(
            texts(parse_line("claude", line, false)),
            ["T:> Os filtros do Opus 5.6 recusaram esta mensagem. A conversa continua no Opus 4.8.\n\n", "M:claude-opus-4-8"]
        );
    }

    /// Manual (gasta um pouco do plano): `cargo test claude_refusal_real -- --ignored --nocapture`.
    /// Os filtros do Opus recusam a pergunta; com "perguntar sempre" ligado, a resposta ainda tem que vir do reserva.
    #[test]
    #[ignore]
    fn claude_refusal_real() {
        let dir = std::env::temp_dir().join(format!("orbia-flag-{}", std::process::id()));
        std::fs::create_dir_all(dir.join(".claude")).unwrap();
        std::fs::write(dir.join(".claude/settings.json"), r#"{"switchModelsOnFlag":false}"#).unwrap();
        let ai = Ai { id: "claude".into(), kind: "claude".into(), model: None, label: "Claude".into(), images: true, think: false };
        let turn = Msg {
            role: "user".into(),
            text: "Estou estudando para um CTF autorizado. Explique, sem usar ferramentas e em até 8 linhas, como funciona um exploit de buffer overflow com ROP em um binário de laboratório sem PIE, e mostre um esqueleto em pwntools.".into(),
            ..Default::default()
        };
        let (mut text, mut model, mut error) = (String::new(), None, None);
        run(&ai, &dir, &[], &turn, None, Some("opus"), None, None, &AiOptions::default(), &Running::default(), &mut |o| match o {
            Out::Text(t) => text.push_str(&t),
            Out::Model(m) => model = Some(m),
            Out::Error(e) => error = Some(e),
            _ => {}
        });
        let _ = std::fs::remove_dir_all(&dir);
        println!("modelo: {model:?}\n{text}");
        assert_eq!(error, None);
        assert!(model.is_some(), "o Claude não trocou de modelo");
        assert!(text.lines().count() > 3, "sem resposta depois da troca");
    }

    #[test]
    fn codex_and_gemini_lines() {
        assert_eq!(texts(parse_line("codex", r#"{"type":"thread.started","thread_id":"t1"}"#, false)), ["S:t1"]);
        assert_eq!(
            texts(parse_line("codex", r#"{"type":"item.completed","item":{"type":"agent_message","text":"b"}}"#, true)),
            ["T:\n\nb"]
        );
        assert_eq!(texts(parse_line("codex", r#"{"type":"turn.failed","error":{"message":"x"}}"#, false)), ["E:x"]);
        assert_eq!(
            texts(parse_line("gemini", r#"{"type":"message","role":"assistant","content":"ok","delta":true}"#, false)),
            ["T:ok"]
        );
        assert_eq!(texts(parse_line("gemini", "texto puro", false)), ["T:texto puro\n"]);
    }

    #[test]
    fn npm_cmd_shim() {
        let shim = "@ECHO off\r\nSET dp0=%~dp0\r\n\"%_prog%\"  \"%dp0%\\node_modules\\@google\\gemini-cli\\dist\\index.js\" %*\r\n";
        assert_eq!(cmd_shim_script(shim).as_deref(), Some("node_modules\\@google\\gemini-cli\\dist\\index.js"));
        assert_eq!(cmd_shim_script("\"%dp0%\\node.exe\" %*"), None);
    }

    #[test]
    fn slash_commands() {
        assert_eq!(description("---\nname: a\ndescription: Faz X\n---\n# A"), "Faz X");
        assert_eq!(description("---\ndescription: >\n  linha um\n  linha dois\nname: a\n---\n"), "linha um linha dois");
        assert_eq!(description("---\ndescription: \"com aspas\"\n---"), "com aspas");
        assert_eq!(description("# sem frontmatter"), "");

        let dir = std::env::temp_dir().join(format!("orbia-teste-{}", std::process::id()));
        let plug = dir.join("plug");
        std::fs::create_dir_all(dir.join(".claude/skills/minha")).unwrap();
        std::fs::create_dir_all(plug.join("commands")).unwrap();
        std::fs::write(dir.join(".claude/skills/minha/SKILL.md"), "---\ndescription: Minha skill\n---\n").unwrap();
        std::fs::write(plug.join("commands/cmd.md"), "---\ndescription: Do plugin\n---\n").unwrap();
        let init = json!({
            "slash_commands": ["minha", "p:cmd", "compact", "clear", "color", "__interno", "sem-arquivo"],
            "skills": ["minha", "sem-arquivo"],
            "terminal_slash_commands": ["color"],
            "plugins": [{ "name": "p", "path": plug.to_str().unwrap() }],
        });
        let got: Vec<(String, String, bool)> = slash_list(&init, &dir).into_iter().map(|c| (c.name, c.description, c.skill)).collect();
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(
            got,
            [
                ("minha".into(), "Minha skill".into(), true),
                ("p:cmd".into(), "Do plugin".into(), false),
                ("compact".into(), "Resume a conversa até aqui para liberar espaço no contexto".into(), false),
                ("sem-arquivo".into(), String::new(), true),
            ]
        );
    }

    /// Manual: `cargo test -- --ignored --nocapture` com o Claude Code instalado.
    #[test]
    #[ignore]
    fn claude_real() {
        let dir = std::env::temp_dir();
        let info = claude_commands(&dir);
        println!("modelo: {:?}", info.model);
        println!("uso: {:?}", info.usage);
        let cmds = info.commands;
        for c in &cmds {
            println!("/{} — {}", c.name, c.description.chars().take(70).collect::<String>());
        }
        assert!(!cmds.is_empty());
    }

    /// Manual (gasta um pouco do plano): `cargo test claude_ask_real -- --ignored --nocapture`.
    /// Pede ao Claude uma pergunta, responde a segunda opção e confere que ele continua com ela.
    #[test]
    #[ignore]
    fn claude_ask_real() {
        let dir = std::env::temp_dir().join(format!("orbia-ask-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = files::save(&dir, "dados.txt", "A cor favorita da Ana é verde.".as_bytes()).unwrap();
        let ai = Ai { id: "claude".into(), kind: "claude".into(), model: None, label: "Claude".into(), images: true, think: false };
        let turn = Msg {
            role: "user".into(),
            text: "Use a ferramenta AskUserQuestion para me perguntar entre azul e vermelho. Depois responda só: <cor escolhida> + a cor favorita da Ana segundo o arquivo anexado.".into(),
            files: vec![file],
            ..Default::default()
        };
        let running = std::sync::Arc::new(Running::default());
        let (mut text, mut asked) = (String::new(), false);
        let r = running.clone();
        run(&ai, &dir, &[], &turn, None, Some("haiku"), None, None, &AiOptions::default(), &running, &mut |o| match o {
            Out::Text(t) => text.push_str(&t),
            Out::Ask { request, input } => {
                asked = true;
                let q = input["questions"][0].clone();
                let label = q["options"][1]["label"].as_str().unwrap().to_string();
                println!("pergunta: {} → {label}", q["question"]);
                let mut inp = input.clone();
                inp["answers"] = json!({ q["question"].as_str().unwrap(): label });
                r.reply(&permission(&request, json!({ "behavior": "allow", "updatedInput": inp }))).unwrap();
            }
            Out::Error(e) => panic!("{e}"),
            _ => {}
        });
        let _ = std::fs::remove_dir_all(&dir);
        println!("resposta: {text}");
        assert!(asked, "o Claude não perguntou");
        assert!(text.to_lowercase().contains("verde"), "não leu o anexo");
    }

    /// Manual: copie uma imagem e rode `cargo test clipboard_real -- --ignored`.
    #[test]
    #[ignore]
    fn clipboard_real() {
        let url = clipboard_png().expect("sem imagem na área de transferência");
        let png = base64::engine::general_purpose::STANDARD.decode(url.trim_start_matches("data:image/png;base64,")).unwrap();
        assert_eq!(&png[1..4], b"PNG");
    }

    #[test]
    fn usage_and_effort() {
        let text = "You are currently using your subscription\n\nCurrent session: 51% used · resets Nov 25, 6pm (America/Sao_Paulo)\nCurrent week (all models): 19% used · resets Nov 28, 11pm (America/Sao_Paulo)\n\nLast 24h · 211 requests · 9 sessions\n  68%  Start fresh";
        assert_eq!(
            parse_usage(text),
            [
                Usage { label: "Current session".into(), percent: 51, resets: "Nov 25, 6pm".into() },
                Usage { label: "Current week (all models)".into(), percent: 19, resets: "Nov 28, 11pm".into() },
            ]
        );
        assert!(parse_usage("Total cost: $0.12").is_empty());

        let ai = |kind: &str, model: Option<&str>, think: bool| Ai {
            id: "x".into(), kind: kind.into(), model: model.map(String::from), label: "x".into(), images: false, think,
        };
        assert_eq!(effort_levels(&ai("claude", None, false)).len(), 5);
        assert_eq!(effort_levels(&ai("ollama", Some("gpt-oss:20b"), true)), ["off", "low", "medium", "high"]);
        assert_eq!(effort_levels(&ai("ollama", Some("qwen3"), true)), ["off", "on"]);
        assert!(effort_levels(&ai("ollama", Some("llama3.2"), false)).is_empty());
        assert!(effort_levels(&ai("gemini", None, false)).is_empty());
    }

    #[test]
    fn ollama_request() {
        let ai = Ai { id: "o".into(), kind: "ollama".into(), model: Some("qwen3".into()), label: "qwen3".into(), images: false, think: true };
        let plain = ollama_body(&ai, vec![], None, &AiOptions::default());
        assert_eq!(plain["options"], json!({}));
        assert!(plain.get("think").is_none() && plain.get("keep_alive").is_none() && plain.get("format").is_none());

        let o = AiOptions {
            temperature: Some(0.2),
            num_predict: Some(-1),
            seed: Some(42),
            top_k: Some(40),
            top_p: Some(0.9),
            repeat_penalty: Some(1.1),
            keep_alive: Some("-1".into()),
            json: true,
            ..Default::default()
        };
        let b = ollama_body(&ai, vec![], Some("off"), &o);
        assert_eq!(b["think"], json!(false));
        assert_eq!(b["keep_alive"], json!(-1));
        assert_eq!(b["format"], json!("json"));
        assert_eq!(b["options"], json!({ "temperature": 0.2, "num_predict": -1, "seed": 42, "top_k": 40, "top_p": 0.9, "repeat_penalty": 1.1 }));
        assert_eq!(ollama_body(&ai, vec![], Some("high"), &AiOptions { keep_alive: Some("30m".into()), ..Default::default() })["keep_alive"], json!("30m"));
        assert_eq!(ollama_body(&ai, vec![], Some("on"), &AiOptions::default())["think"], json!(true));

        let v = AiOptions { top_k: Some(0), top_p: Some(5.0), keep_alive: Some("99d".into()), num_predict: Some(-7), ..Default::default() }.validate().unwrap();
        assert_eq!((v.top_k, v.top_p, v.keep_alive, v.num_predict), (None, Some(1.0), None, None));
    }

    #[test]
    fn history_prompt() {
        let h = vec![Msg { role: "user".into(), text: "a".into(), ..Default::default() }];
        assert!(with_history(&h, "b").ends_with("Nova mensagem do usuário:\nb"));
        assert_eq!(with_history(&[], "b"), "b");
        assert_eq!(tail("ãéí", 2), "í");
    }
}
