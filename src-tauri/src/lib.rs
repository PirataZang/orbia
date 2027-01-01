mod auth;
mod files;
mod settings;
mod tools;

use base64::Engine;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};
use tools::{Ai, AiOptions, Msg, Out, Running};

#[derive(Serialize, Deserialize, Clone)]
struct Conversation {
    id: String,
    title: String,
    ai: Ai,
    session: Option<String>,
    /// Modelo escolhido no Orbia para esta conversa (`--model`); None usa o da ferramenta.
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    effort: Option<String>,
    /// Claude: modo de permissão (`tools::MODES`).
    #[serde(default)]
    mode: Option<String>,
    messages: Vec<Msg>,
    updated: u64,
}

#[derive(Serialize)]
struct Summary {
    id: String,
    title: String,
    ai: String,
    kind: String,
    updated: u64,
}

#[derive(Deserialize)]
struct Upload {
    data: String, // data URL
    #[serde(default)]
    name: String,
}

#[derive(Serialize, Clone)]
#[serde(tag = "type", rename_all = "lowercase")]
enum Ev {
    Delta { text: String },
    Thinking { text: String },
    /// O Claude Code trocou o modelo da conversa.
    Model { model: String },
    Error { text: String },
    /// Pergunta do Claude; `at` = posição na resposta (UTF-16).
    Ask { request: String, input: serde_json::Value, at: usize },
    Done,
}

#[derive(Default)]
struct Runs(Mutex<HashMap<String, Arc<Running>>>);

fn now() -> u128 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis()
}

fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|e| e.to_string())
}

fn check_id(id: &str) -> Result<(), String> {
    if !id.is_empty() && id.len() <= 32 && id.bytes().all(|b| b.is_ascii_alphanumeric()) {
        Ok(())
    } else {
        Err("id inválido".into())
    }
}

fn conv_file(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    check_id(id)?;
    Ok(data_dir(app)?.join("conversas").join(format!("{id}.json")))
}

/// Pasta vazia onde os CLIs rodam e onde ficam as imagens da conversa.
fn work_dir(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    check_id(id)?;
    let d = data_dir(app)?.join("trabalho").join(id);
    std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    Ok(d)
}

fn read_conv(app: &AppHandle, id: &str) -> Result<Conversation, String> {
    let s = std::fs::read_to_string(conv_file(app, id)?).map_err(|_| "Conversa não encontrada.".to_string())?;
    serde_json::from_str(&s).map_err(|e| e.to_string())
}

fn write_conv(app: &AppHandle, c: &Conversation) -> Result<(), String> {
    let f = conv_file(app, &c.id)?;
    std::fs::create_dir_all(f.parent().unwrap()).map_err(|e| e.to_string())?;
    let tmp = f.with_extension("tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(c).unwrap()).map_err(|e| e.to_string())?;
    std::fs::rename(tmp, f).map_err(|e| e.to_string())
}

#[tauri::command]
async fn scan() -> tools::Scan {
    tauri::async_runtime::spawn_blocking(tools::scan).await.unwrap_or(tools::Scan { ais: vec![], ollama_installed: false })
}

#[tauri::command]
async fn commands(app: AppHandle) -> tools::ClaudeInfo {
    let Ok(dir) = data_dir(&app).map(|d| d.join("comandos")) else { return tools::ClaudeInfo::default() };
    let _ = std::fs::create_dir_all(&dir);
    tauri::async_runtime::spawn_blocking(move || tools::claude_commands(&dir)).await.unwrap_or_default()
}

// ---------- opções do Orbia por IA ----------

type Options = HashMap<String, AiOptions>;

fn read_options(app: &AppHandle) -> Options {
    data_dir(app)
        .ok()
        .and_then(|d| std::fs::read(d.join("opcoes.json")).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

#[tauri::command]
fn get_options(app: AppHandle) -> Options {
    read_options(&app)
}

#[tauri::command]
fn set_options(app: AppHandle, ai_id: String, options: AiOptions) -> Result<AiOptions, String> {
    if ai_id.is_empty() || ai_id.len() > 200 {
        return Err("IA inválida".into());
    }
    let options = options.validate()?;
    let mut all = read_options(&app);
    all.insert(ai_id, options.clone());
    let dir = data_dir(&app)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::fs::write(dir.join("opcoes.json"), serde_json::to_vec_pretty(&all).unwrap()).map_err(|e| e.to_string())?;
    Ok(options)
}

// ---------- configuração das ferramentas ----------

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn ollama_info(model: String) -> Result<tools::OllamaInfo, String> {
    blocking(move || tools::ollama_info(&model)).await
}

#[derive(Serialize)]
struct Rules {
    path: String,
    content: String,
}

#[tauri::command]
fn claude_rules() -> Rules {
    let home = settings::home();
    Rules { path: settings::rules_file(&home).display().to_string(), content: settings::read_rules(&home) }
}

#[tauri::command]
fn save_claude_rules(content: String) -> Result<(), String> {
    settings::save_rules(&settings::home(), &content)
}

/// Pasta de skills: `local` = as do Orbia para IAs locais (Ollama); senão as do Claude Code.
fn skills_root(app: &AppHandle, local: bool) -> Result<PathBuf, String> {
    Ok(if local { data_dir(app)?.join("skills") } else { settings::claude_skills(&settings::home()) })
}

#[tauri::command]
fn read_skill(app: AppHandle, name: String, local: Option<bool>) -> Result<String, String> {
    settings::read_skill(&skills_root(&app, local.unwrap_or(false))?, &name)
}

#[tauri::command]
fn save_skill(app: AppHandle, name: String, content: String, local: Option<bool>) -> Result<(), String> {
    settings::save_skill(&skills_root(&app, local.unwrap_or(false))?, &name, &content)
}

#[tauri::command]
fn delete_skill(app: AppHandle, name: String, local: Option<bool>) -> Result<(), String> {
    settings::delete_skill(&skills_root(&app, local.unwrap_or(false))?, &name)
}

#[derive(Serialize)]
struct LocalSkills {
    skills: Vec<settings::UserSkill>,
    /// Skills do Claude que dá para copiar para cá.
    claude: Vec<settings::UserSkill>,
}

#[tauri::command]
fn local_skills(app: AppHandle) -> Result<LocalSkills, String> {
    Ok(LocalSkills {
        skills: settings::user_skills(&skills_root(&app, true)?),
        claude: settings::user_skills(&skills_root(&app, false)?),
    })
}

#[tauri::command]
fn import_skill(app: AppHandle, name: String) -> Result<(), String> {
    settings::import_skill(&skills_root(&app, false)?, &skills_root(&app, true)?, &name)
}

#[tauri::command]
async fn plugin_toggle(id: String, enable: bool) -> Result<String, String> {
    blocking(move || settings::plugin_toggle(&id, enable)).await?
}

#[tauri::command]
async fn plugin_install(id: String) -> Result<String, String> {
    blocking(move || settings::plugin_install(&id)).await?
}

#[tauri::command]
async fn marketplace_add(source: String) -> Result<String, String> {
    blocking(move || settings::marketplace_add(&source)).await?
}

#[tauri::command]
async fn claude_usage(app: AppHandle) -> Vec<tools::Usage> {
    let Ok(dir) = data_dir(&app).map(|d| d.join("comandos")) else { return vec![] };
    let _ = std::fs::create_dir_all(&dir);
    blocking(move || tools::claude_usage(&dir)).await.unwrap_or_default()
}

#[tauri::command]
async fn mcp_add(name: String, http: bool, target: String, args: Vec<String>) -> Result<String, String> {
    blocking(move || settings::mcp_add(&name, http, &target, &args)).await?
}

#[tauri::command]
async fn mcp_remove(name: String) -> Result<String, String> {
    blocking(move || settings::mcp_remove(&name)).await?
}

// ---------- conta (login) ----------

#[derive(Serialize, Clone)]
struct LoginEv {
    text: String,
    done: bool,
    ok: bool,
}

#[tauri::command]
fn tool_effort(kind: String) -> tools::ToolEffort {
    tools::tool_effort(&kind, &settings::home())
}

#[tauri::command]
async fn account(kind: String) -> Result<auth::Account, String> {
    blocking(move || auth::account(&kind)).await?
}

#[tauri::command]
async fn logout(kind: String) -> Result<String, String> {
    blocking(move || auth::logout(&kind)).await?
}

#[tauri::command]
fn login(logins: State<Arc<auth::Logins>>, kind: String, console: bool, on_event: Channel<LoginEv>) -> Result<(), String> {
    auth::login(logins.inner().clone(), &kind, console, move |text, done, ok| {
        let _ = on_event.send(LoginEv { text, done, ok });
    })
}

#[tauri::command]
fn login_input(logins: State<Arc<auth::Logins>>, text: String) -> Result<(), String> {
    logins.input(&text)
}

#[tauri::command]
fn login_cancel(logins: State<Arc<auth::Logins>>) {
    logins.cancel();
}

#[tauri::command]
async fn clipboard_image() -> Option<String> {
    tauri::async_runtime::spawn_blocking(tools::clipboard_png).await.ok().flatten()
}

#[tauri::command]
fn list_conversations(app: AppHandle) -> Result<Vec<Summary>, String> {
    let dir = data_dir(&app)?.join("conversas");
    let mut v: Vec<Summary> = std::fs::read_dir(dir)
        .map(|rd| rd.flatten().collect::<Vec<_>>())
        .unwrap_or_default()
        .into_iter()
        .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
        .filter_map(|e| serde_json::from_slice::<Conversation>(&std::fs::read(e.path()).ok()?).ok())
        .map(|c| Summary { id: c.id, title: c.title, kind: c.ai.kind, ai: c.ai.label, updated: c.updated })
        .collect();
    v.sort_by(|a, b| b.updated.cmp(&a.updated));
    Ok(v)
}

/// Devolve a conversa com as imagens já como data URLs, prontas para a tela.
#[tauri::command]
fn load_conversation(app: AppHandle, id: String) -> Result<Conversation, String> {
    let mut c = read_conv(&app, &id)?;
    let dir = work_dir(&app, &id)?;
    for m in &mut c.messages {
        m.images = m
            .images
            .iter()
            .filter_map(|n| {
                let b = std::fs::read(dir.join(n)).ok()?;
                let ext = n.rsplit('.').next().unwrap_or("png").replace("jpg", "jpeg");
                Some(format!("data:image/{ext};base64,{}", base64::engine::general_purpose::STANDARD.encode(b)))
            })
            .collect();
    }
    Ok(c)
}

#[tauri::command]
fn delete_conversation(app: AppHandle, id: String) -> Result<(), String> {
    let _ = std::fs::remove_file(conv_file(&app, &id)?);
    let _ = std::fs::remove_dir_all(data_dir(&app)?.join("trabalho").join(&id));
    Ok(())
}

/// Resposta do usuário a uma pergunta do Claude. `answers` None = pulou a pergunta.
/// Num plano (modo Planejar), `answers["aprovado"] == "sim"` executa; senão `answers["ajuste"]` volta ao Claude.
#[tauri::command]
fn answer(runs: State<Runs>, id: String, request: String, answers: Option<HashMap<String, String>>) -> Result<(), String> {
    let r = runs.0.lock().unwrap().get(&id).cloned().ok_or("A IA já terminou de responder.")?;
    let mut asks = r.asks.lock().unwrap();
    let ask = asks.iter_mut().find(|a| a.request == request && a.answers.is_none()).ok_or("Essa pergunta já foi respondida.")?;
    let plan = ask.input.get("plan").is_some();
    let approved = answers.as_ref().and_then(|a| a.get("aprovado")).is_some_and(|v| v == "sim");
    let response = match &answers {
        // Aprovar o plano sai do modo Planejar para o Executar, como no terminal.
        _ if plan && approved => serde_json::json!({
            "behavior": "allow",
            "updatedInput": ask.input,
            "updatedPermissions": [{ "type": "setMode", "mode": "acceptEdits", "destination": "session" }],
        }),
        _ if plan => {
            let tweak = answers.as_ref().and_then(|a| a.get("ajuste")).map(|s| s.trim()).filter(|s| !s.is_empty());
            serde_json::json!({ "behavior": "deny", "message": match tweak {
                Some(t) => format!("O usuário quer mudar o plano antes de executar: {t}"),
                None => "O usuário ainda não aprovou o plano. Pare aqui e espere a próxima mensagem dele.".to_string(),
            }})
        }
        Some(a) => {
            let mut input = ask.input.clone();
            input["answers"] = serde_json::json!(a);
            serde_json::json!({ "behavior": "allow", "updatedInput": input })
        }
        None => serde_json::json!({ "behavior": "deny", "message": "O usuário preferiu não responder. Siga com o que fizer mais sentido." }),
    };
    r.reply(&tools::permission(&request, response))?;
    ask.answers = Some(serde_json::json!(answers.unwrap_or_default()));
    Ok(())
}

#[tauri::command]
fn stop(runs: State<Runs>, id: String) {
    if let Some(r) = runs.0.lock().unwrap().get(&id) {
        r.stop();
    }
}

/// A conversa com a resposta da IA (o que chegou até agora) no fim.
fn with_reply(conv: &Conversation, session: &Option<String>, model: &Option<String>, reply: &str, thinking: &str, asks: Vec<tools::Ask>) -> Conversation {
    let mut c = conv.clone();
    c.session = session.clone();
    c.model = model.clone();
    if !reply.is_empty() || !thinking.is_empty() || !asks.is_empty() {
        c.messages.push(Msg { role: "assistant".into(), text: reply.into(), thinking: thinking.into(), asks, ..Default::default() });
    }
    c.updated = now() as u64;
    c
}

/// Salva a mensagem, roda a IA em segundo plano e devolve o id da conversa na hora.
#[tauri::command]
fn send(
    app: AppHandle,
    runs: State<Runs>,
    conv_id: Option<String>,
    ai: Ai,
    text: String,
    attachments: Vec<Upload>,
    model: Option<String>,
    effort: Option<String>,
    mode: Option<String>,
    on_event: Channel<Ev>,
) -> Result<String, String> {
    let mut conv = match &conv_id {
        Some(id) => read_conv(&app, id)?,
        None => {
            let id = format!("{:x}", now());
            let title: String = text.lines().next().unwrap_or("").chars().take(48).collect();
            let title = if title.trim().is_empty() { "Imagem".into() } else { title };
            Conversation { id, title, ai, session: None, model: None, effort: None, mode: None, messages: vec![], updated: 0 }
        }
    };
    let id = conv.id.clone();
    if runs.0.lock().unwrap().contains_key(&id) {
        return Err("Essa conversa ainda está respondendo.".into());
    }
    let dir = work_dir(&app, &id)?;
    let mut names = vec![];
    let mut attached = vec![];
    for (i, up) in attachments.iter().enumerate() {
        let (head, b64) = up.data.split_once(',').ok_or("anexo inválido")?;
        let bytes = base64::engine::general_purpose::STANDARD.decode(b64).map_err(|_| "anexo inválido")?;
        let ext = match head {
            h if h.starts_with("data:image/png") => "png",
            h if h.starts_with("data:image/jpeg") => "jpg",
            h if h.starts_with("data:image/webp") => "webp",
            h if h.starts_with("data:image/gif") => "gif",
            _ => "",
        };
        // Imagem vai como imagem só para quem enxerga; o resto (e imagem para quem não enxerga) vira arquivo.
        if ext.is_empty() || !conv.ai.images {
            let original = if up.name.is_empty() { format!("arquivo-{}", i + 1) } else { up.name.clone() };
            attached.push(files::save(&dir, &original, &bytes)?);
            continue;
        }
        let name = format!("imagem-{}-{}.{ext}", now(), i + 1);
        std::fs::write(dir.join(&name), bytes).map_err(|e| e.to_string())?;
        names.push(name);
    }
    conv.model = model.filter(|m| tools::valid_model(m));
    conv.effort = effort.filter(|e| tools::effort_levels(&conv.ai).contains(&e.as_str()));
    conv.mode = mode.filter(|m| conv.ai.kind == "claude" && tools::MODES.contains(&m.as_str()));
    let history = conv.messages.clone();
    let mut opts = read_options(&app).remove(&conv.ai.id).unwrap_or_default();
    let mut skill = None;
    if conv.ai.kind == "ollama" {
        let root = skills_root(&app, true)?;
        // Skills sempre ativas entram nas instruções de sistema.
        for name in &opts.skills {
            if let Ok(md) = settings::read_skill(&root, name) {
                opts.system.push_str(&format!("\n\n# Skill “{name}”\n{}", settings::skill_body(&md)));
            }
        }
        // `/nome` no começo da mensagem chama a skill só nesta mensagem.
        let called = text.trim_start().strip_prefix('/').and_then(|r| r.split_whitespace().next()).unwrap_or("");
        if let Ok(md) = settings::read_skill(&root, called) {
            skill = Some(tools::SkillUse { name: called.into(), content: settings::skill_body(&md).into() });
        }
    }
    let turn = Msg { role: "user".into(), text, images: names, files: attached, skill, ..Default::default() };
    conv.messages.push(turn.clone());
    conv.updated = now() as u64;
    write_conv(&app, &conv)?;

    let running = Arc::new(Running::default());
    runs.0.lock().unwrap().insert(id.clone(), running.clone());
    std::thread::spawn(move || {
        let mut reply = String::new();
        let mut thinking = String::new();
        let mut error: Option<String> = None;
        let mut session = conv.session.clone();
        let mut model = conv.model.clone();
        let r = running.clone();
        // Grava no meio do turno também: se o app fechar enquanto o Claude espera uma resposta,
        // a conversa não perde a sessão, o que já veio da resposta nem as perguntas respondidas.
        let mut saved_answers = 0;
        let save = |session: &Option<String>, model: &Option<String>, reply: &str, thinking: &str| {
            let asks = r.asks.lock().unwrap().clone();
            let _ = write_conv(&app, &with_reply(&conv, session, model, reply, thinking, asks));
        };
        tools::run(&conv.ai, &dir, &history, &turn, session.clone().as_deref(), conv.model.as_deref(), conv.effort.as_deref(), conv.mode.as_deref(), &opts, &running, &mut |o| {
            match o {
                Out::Text(t) => {
                    reply.push_str(&t);
                    let _ = on_event.send(Ev::Delta { text: t });
                }
                Out::Thinking(t) => {
                    thinking.push_str(&t);
                    let _ = on_event.send(Ev::Thinking { text: t });
                }
                Out::Session(s) => {
                    if session.as_deref() != Some(s.as_str()) {
                        session = Some(s);
                        save(&session, &model, &reply, &thinking);
                    }
                }
                Out::Model(m) => {
                    let _ = on_event.send(Ev::Model { model: m.clone() });
                    model = Some(m);
                    save(&session, &model, &reply, &thinking);
                }
                Out::Error(e) => {
                    let _ = on_event.send(Ev::Error { text: e.clone() });
                    error = Some(e);
                }
                Out::Ask { request, input } => {
                    let at = reply.encode_utf16().count();
                    r.asks.lock().unwrap().push(tools::Ask { at, request: request.clone(), input: input.clone(), answers: None });
                    save(&session, &model, &reply, &thinking);
                    let _ = on_event.send(Ev::Ask { request, input, at });
                }
                Out::Reply(_) | Out::End => {}
            }
            // Resposta nova a uma pergunta: grava assim que o Claude volta a escrever.
            let answered = r.asks.lock().unwrap().iter().filter(|a| a.answers.is_some()).count();
            if answered > saved_answers {
                saved_answers = answered;
                save(&session, &model, &reply, &thinking);
            }
        });
        let asks = std::mem::take(&mut *running.asks.lock().unwrap());
        let mut done = with_reply(&conv, &session, &model, &reply, &thinking, asks);
        if let Some(e) = error {
            done.messages.push(Msg { role: "assistant".into(), text: e, error: true, ..Default::default() });
        }
        let _ = write_conv(&app, &done);
        app.state::<Runs>().0.lock().unwrap().remove(&done.id);
        let _ = on_event.send(Ev::Done);
    });
    Ok(id)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(Runs::default())
        .manage(Arc::new(auth::Logins::default()))
        .invoke_handler(tauri::generate_handler![
            scan,
            commands,
            clipboard_image,
            get_options,
            set_options,
            ollama_info,
            claude_rules,
            save_claude_rules,
            read_skill,
            save_skill,
            delete_skill,
            local_skills,
            import_skill,
            plugin_toggle,
            plugin_install,
            marketplace_add,
            claude_usage,
            mcp_add,
            mcp_remove, list_conversations, load_conversation, delete_conversation, answer, stop, send, account, logout, login, login_input, login_cancel, tool_effort])
        .run(tauri::generate_context!())
        .expect("erro ao abrir o Orbia");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reply_snapshot() {
        let ai = Ai { id: "claude".into(), kind: "claude".into(), model: None, label: "Claude".into(), images: true, think: false };
        let user = Msg { role: "user".into(), text: "oi".into(), ..Default::default() };
        let conv = Conversation { id: "a1".into(), title: "oi".into(), ai, session: None, model: None, effort: None, mode: None, messages: vec![user], updated: 0 };
        // Só a sessão: nada de mensagem vazia da IA, mas a sessão já fica guardada.
        let c = with_reply(&conv, &Some("s1".into()), &None, "", "", vec![]);
        assert_eq!((c.session.as_deref(), c.messages.len()), (Some("s1"), 1));
        // Pergunta pendente no meio da resposta: vai para o arquivo junto com o texto parcial.
        let ask = tools::Ask { at: 3, request: "r1".into(), input: serde_json::json!({ "questions": [] }), answers: None };
        let c = with_reply(&conv, &Some("s1".into()), &Some("claude-opus-4-8".into()), "Ok.", "", vec![ask]);
        let back: Conversation = serde_json::from_slice(&serde_json::to_vec(&c).unwrap()).unwrap();
        assert_eq!(back.messages[1].text, "Ok.");
        assert_eq!(back.model.as_deref(), Some("claude-opus-4-8"));
        assert_eq!(back.messages[1].asks[0].request, "r1");
        assert!(back.messages[1].asks[0].answers.is_none());
    }
}
