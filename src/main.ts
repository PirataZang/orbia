import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource-variable/sora";
import "./style.css";
import { invoke, Channel } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { marked } from "marked";
import DOMPurify from "dompurify";
import hljs from "highlight.js/lib/common";

type Ai = { id: string; kind: string; model: string | null; label: string; images: boolean; think?: boolean };
type FileRef = { name: string; size: number; kind: string };
type AskQ = { question: string; header?: string; multiSelect?: boolean; options: { label: string; description?: string }[] };
/// Pergunta do Claude (AskUserQuestion). `sel`/`other` só existem na tela, enquanto o usuário escolhe.
type Ask = {
  at: number;
  request: string;
  input: { questions?: AskQ[]; plan?: string };
  answers: Record<string, string> | null;
  sel?: Record<number, string[]>;
  other?: Record<number, string>;
  step?: number;
  focus?: boolean;
  err?: string;
};
type Msg = {
  role: "user" | "assistant";
  text: string;
  images: string[];
  files?: FileRef[];
  asks?: Ask[];
  error?: boolean;
  streaming?: boolean;
  thinking?: string;
  showThinking?: boolean;
};
type Account = { logged_in: boolean; facts: [string, string][]; can_login: boolean; note: string };
type Conv = { id: string | null; ai: Ai; messages: Msg[]; busy?: boolean; model?: string | null; effort?: string | null; mode?: string | null };
type Summary = { id: string; title: string; ai: string; kind: string; updated: number };
type SlashCmd = { name: string; description: string; skill: boolean };
type AiOptions = {
  model: string | null;
  effort: string | null;
  system: string;
  temperature: number | null;
  num_ctx: number | null;
  num_predict: number | null;
  seed: number | null;
  top_k: number | null;
  top_p: number | null;
  min_p: number | null;
  repeat_penalty: number | null;
  keep_alive: string | null;
  json: boolean;
  mode: string | null;
  skills: string[];
};
type Usage = { label: string; percent: number; resets: string };
type ClaudeInfo = {
  commands: SlashCmd[];
  model: string | null;
  user_skills: { name: string; description: string }[];
  plugins: { id: string; name: string; enabled: boolean; skills: string[] }[];
  mcps: { name: string; status: string; source: string }[];
  usage: Usage[];
};
type OllamaInfo = { family: string; parameters: string; quantization: string; context: number | null; capabilities: string[]; size: number | null };
type Ev =
  | { type: "delta"; text: string }
  | { type: "thinking"; text: string }
  | { type: "model"; model: string }
  | { type: "error"; text: string }
  | { type: "ask"; request: string; input: Ask["input"]; at: number }
  | { type: "done" };

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// Ícones num traço só (24px, stroke 2).
const svg = (d: string, size = 18) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const icon = {
  plus: svg('<path d="M12 5v14M5 12h14"/>', 16),
  refresh: (s = 15) => svg('<path d="M21 12a9 9 0 1 1-2.6-6.4"/><path d="M21 4v5h-5"/>', s),
  clip: svg('<path d="M21.4 11.1 12.2 20.3a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5"/>', 19),
  up: svg('<path d="M12 19V5M6 11l6-6 6 6"/>'),
  stop: '<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><rect width="12" height="12" rx="2.5" fill="currentColor"/></svg>',
  x: svg('<path d="M6 6l12 12M18 6 6 18"/>', 12),
  trash: svg('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/>', 15),
  copy: svg('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/>', 14),
  check: svg('<path d="m5 12 5 5 9-10"/>', 14),
  alert: svg('<circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16.5v.01"/>', 16),
  gear: svg('<path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/>', 18),
  back: svg('<path d="M15 18l-6-6 6-6"/>', 18),
  command: svg('<path d="M15 6v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3V6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3"/>', 19),
  file: svg('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>', 18),
  ask: svg('<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5v.2M12 17v.01"/>', 16),
  link: svg('<path d="M14 4h6v6M20 4l-9 9M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/>', 14),
};
// Marca de cada IA no histórico.
const kindIcon: Record<string, string> = {
  ollama: svg('<rect x="6" y="6" width="12" height="12" rx="2.5"/><path d="M9 2.5v3.5M15 2.5v3.5M9 18v3.5M15 18v3.5M2.5 9H6M2.5 15H6M18 9h3.5M18 15h3.5"/>', 15),
  claude: svg('<path d="M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6 5.6 18.4"/>', 15),
  gemini: svg('<path d="M12 3c.6 4.6 3.4 7.4 9 9-5.6 1.6-8.4 4.4-9 9-.6-4.6-3.4-7.4-9-9 5.6-1.6 8.4-4.4 9-9z"/>', 15),
  codex: svg('<rect x="3" y="4" width="18" height="16" rx="3"/><path d="m7 9 3 3-3 3M13 15h4"/>', 15),
};
const MODELS: { id: string | null; name: string; desc: string }[] = [
  { id: null, name: "Padrão", desc: "O modelo configurado no seu Claude Code" },
  { id: "fable", name: "Fable", desc: "O mais capaz, para os trabalhos mais longos. Pode exigir créditos de uso" },
  { id: "opus", name: "Opus", desc: "Para tarefas difíceis e código" },
  { id: "sonnet", name: "Sonnet", desc: "Equilíbrio entre qualidade e velocidade" },
  { id: "haiku", name: "Haiku", desc: "O mais rápido, para perguntas simples" },
];
// Versões fixas. Os cartões acima usam sempre a versão mais nova de cada família.
const VERSIONS = [
  "claude-fable-5-1", "claude-fable-5",
  "claude-opus-5-5", "claude-opus-5", "claude-opus-4-8", "claude-opus-4-7", "claude-opus-4-6",
  "claude-sonnet-5-5", "claude-sonnet-5", "claude-sonnet-4-6",
  "claude-haiku-4-5",
];
// Modelos que o usuário adicionou pelo nome.
let myModels: string[] = JSON.parse(localStorage.getItem("orbia.modelos") ?? "[]");
function saveMyModels(list: string[]) {
  myModels = list;
  localStorage.setItem("orbia.modelos", JSON.stringify(list));
}
const validModel = (m: string) => m.length <= 80 && /^[a-z0-9][a-z0-9\-._:/@[\]]*$/i.test(m); // igual a `valid_model` no backend

/// `claude-opus-4-8` → `Opus 4.8`.
function modelName(id: string): string {
  const known = MODELS.find((m) => m.id === id);
  if (known) return known.name;
  const m = id.match(/^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?!\d)/);
  return m ? `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ""}` : id;
}

/// Cartões dos modelos atuais e a lista com as outras versões e os adicionados pelo usuário.
function modelPicker(value: string | null): string {
  const card = MODELS.some((m) => m.id === value);
  const extra = [...myModels, ...(value && !card && !VERSIONS.includes(value) && !myModels.includes(value) ? [value] : [])];
  const opt = (id: string) => `<option value="${esc(id)}"${id === value ? " selected" : ""}>${esc(modelName(id))}</option>`;
  return `<div class="models">${MODELS.map(
    (m) => `<button type="button" class="model" data-model="${m.id ?? ""}" aria-pressed="${m.id === value}">
      <span class="p-name">${m.name}</span><span class="p-desc">${m.id ? m.desc : esc(claudeModel ? `${m.desc}: ${claudeModel}` : m.desc)}</span></button>`,
  ).join("")}</div>
  <div class="s-row"><select class="s-select" data-versions aria-label="Outros modelos"><option value="" disabled${card ? " selected" : ""}>Outras versões…</option>${VERSIONS.map(opt).join("")}${
    extra.length ? `<optgroup label="Adicionados por você">${extra.map(opt).join("")}</optgroup>` : ""
  }<option value="+">Adicionar pelo nome…</option></select>${value && myModels.includes(value) ? `<button type="button" class="btn-sm" data-forget>Remover da lista</button>` : ""}</div>
  <div class="s-row" data-add hidden><input class="s-input" placeholder="Ex.: claude-opus-4-5" aria-label="Nome do modelo" autocomplete="off" spellcheck="false" /><button type="button" class="btn-sm primary">Adicionar</button><span class="s-status" role="status"></span></div>`;
}

function bindModels(root: HTMLElement, value: string | null, onPick: (m: string | null) => void) {
  root.querySelectorAll<HTMLButtonElement>("[data-model]").forEach((b) => (b.onclick = () => onPick(b.dataset.model || null)));
  const list = root.querySelector<HTMLSelectElement>("[data-versions]");
  const form = root.querySelector<HTMLElement>("[data-add]"); // o painel já está dentro do <form> da mensagem
  if (!list || !form) return;
  const input = form.querySelector("input")!;
  list.onchange = () => {
    form.hidden = list.value !== "+";
    if (!form.hidden) input.focus();
    else if (list.value) onPick(list.value);
  };
  const add = () => {
    const id = input.value.trim();
    if (!validModel(id)) {
      form.querySelector(".s-status")!.textContent = "Use o nome do modelo, sem espaços.";
      return;
    }
    if (!MODELS.some((m) => m.id === id) && !VERSIONS.includes(id) && !myModels.includes(id)) saveMyModels([...myModels, id]);
    onPick(id);
  };
  form.querySelector("button")!.onclick = add;
  input.onkeydown = (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault(); // não envia a mensagem
    add();
  };
  const forget = root.querySelector<HTMLButtonElement>("[data-forget]");
  if (forget)
    forget.onclick = () => {
      saveMyModels(myModels.filter((m) => m !== value));
      onPick(null);
    };
}
// Níveis de esforço que cada ferramenta aceita (igual a `effort_levels` no backend).
function effortLevels(a: Ai | undefined): string[] {
  if (a?.kind === "claude") return ["low", "medium", "high", "xhigh", "max"];
  if (a?.kind === "codex") return ["low", "medium", "high", "xhigh"];
  if (a?.kind === "ollama" && a.think) return a.model?.startsWith("gpt-oss") ? ["off", "low", "medium", "high"] : ["off", "on"];
  return [];
}
const EFFORT: Record<string, [string, string]> = {
  low: ["low", "Responde rápido e gasta pouco do limite. Bom para perguntas simples."],
  medium: ["medium", "Equilíbrio entre rapidez e cuidado."],
  high: ["high", "Pensa mais antes de responder. Bom para código e problemas com várias etapas."],
  xhigh: ["xhigh", "Raciocínio bem mais longo. Mais lento e gasta mais do limite."],
  max: ["max", "O máximo de raciocínio. O mais lento e o que mais gasta."],
  off: ["desligado", "Responde direto, sem a etapa de raciocínio."],
  on: ["ligado", "Pensa antes de responder. Mais lento, respostas mais cuidadosas."],
};

// Modos de permissão do Claude Code (`--permission-mode`), na ordem em que o Shift+Tab passa.
const MODES: { id: string; name: string; desc: string }[] = [
  { id: "acceptEdits", name: "Executar", desc: "Cria e edita arquivos na pasta da conversa. Comandos que pedem permissão são recusados." },
  { id: "plan", name: "Planejar", desc: "Só lê e monta um plano. Nada muda até você aprovar." },
  { id: "auto", name: "Auto", desc: "Um verificador do Claude aprova sozinho as ações seguras e recusa as arriscadas." },
  { id: "bypassPermissions", name: "Pass", desc: "Faz tudo sem pedir permissão, inclusive rodar comandos no seu PC." },
];
const modeOf = (c: Conv | null) => MODES.find((m) => m.id === c?.mode) ?? MODES[0];

// Esforço configurado na própria ferramenta (settings.json do Claude, config.toml do Codex).
type ToolEffort = { level: string | null; models: Record<string, string> };
const toolEffort: Record<string, ToolEffort> = {};
function toolDefault(a: Ai, model?: string | null): string | null {
  const t = toolEffort[a.kind];
  if (!t) return null;
  const m = (a.kind === "claude" ? model ?? claudeModel : null) ?? "";
  const key = m && Object.keys(t.models).find((k) => k === m || (!m.startsWith("claude-") && k.includes(m)));
  return (key ? t.models[key] : null) ?? t.level;
}

/// Trilho "Mais rápido → Mais inteligente" com os níveis da IA. `null` = padrão da ferramenta, que aparece marcado.
function effortPicker(a: Ai, value: string | null | undefined, model?: string | null): string {
  const levels = effortLevels(a);
  if (!levels.length) return "";
  const v = value ?? null;
  const def = v ? null : toolDefault(a, model);
  if (levels.join() === "off,on") {
    const on = v !== "off";
    return `<div class="think-row"><button type="button" class="switch" role="switch" data-think="${on ? "off" : "on"}" aria-checked="${on}" aria-label="Pensar antes de responder"><i></i></button>
      <div class="s-main"><span class="p-name">Pensar antes de responder</span><span class="p-desc">${
        on
          ? "Ligado (think=true): o modelo raciocina antes de responder. O raciocínio aparece recolhido acima da resposta."
          : "Desligado (think=false): responde direto, mais rápido."
      }</span></div></div>`;
  }
  return `<div class="effort" role="radiogroup" aria-label="Esforço">
    <div class="effort-ends"><span>Mais rápido</span><span>Mais inteligente</span></div>
    <div class="effort-track" style="--n:${levels.length}">${levels
      .map((l) => `<button type="button" role="radio" data-effort="${l}" aria-checked="${l === (v ?? def)}"${l === def ? ' class="is-default"' : ""}><i></i><span>${EFFORT[l][0]}</span></button>`)
      .join("")}</div>
    <p class="effort-note">${
      v
        ? `${esc(EFFORT[v][1])} <button type="button" class="link" data-effort="">Usar o padrão</button>`
        : def && EFFORT[def]
          ? `Padrão do seu ${esc(KIND[a.kind])}: <strong>${esc(EFFORT[def][0])}</strong>. ${esc(EFFORT[def][1])}`
          : `Padrão: o ${esc(KIND[a.kind] ?? "app")} decide.`
    }</p></div>`;
}

function effortLabel(a: Ai, e: string): string {
  if (a.kind !== "ollama") return `esforço ${EFFORT[e]?.[0] ?? e}`;
  return e === "on" || e === "off" ? `pensar ${EFFORT[e][0]}` : `raciocínio ${e}`;
}

function bindEffort(root: HTMLElement, onPick: (e: string | null) => void) {
  root.querySelectorAll<HTMLButtonElement>("[data-effort]").forEach((b) => (b.onclick = () => onPick(b.dataset.effort || null)));
  root.querySelectorAll<HTMLButtonElement>("[data-think]").forEach((b) => (b.onclick = () => onPick(b.dataset.think!)));
}
const logo = (cls: string) => `<svg class="logo ${cls}" viewBox="0 0 100 100" aria-hidden="true"><use href="#saturno"/></svg>`;

const KIND: Record<string, string> = { ollama: "Ollama", claude: "Claude Code", gemini: "Gemini CLI", codex: "OpenAI Codex" };
const INSTALL: Record<string, string> = {
  claude: "https://docs.anthropic.com/en/docs/claude-code",
  gemini: "https://github.com/google-gemini/gemini-cli",
  codex: "https://github.com/openai/codex",
};
const WINDOWS = navigator.userAgent.includes("Windows");

let ais: Ai[] = [];
let scanning = true;
let ollamaInstalled = false;
let summaries: Summary[] = [];
let current: Conv | null = null;
// Anexos ainda não enviados. `image`: vai como imagem (a IA enxerga); o resto vira arquivo.
let pending: { data: string; name: string; size: number; image: boolean }[] = [];
let slashCmds: SlashCmd[] | null = null; // comandos e skills do Claude Code; null enquanto carrega
let claudeModel: string | null = null;
let claudeInfo: ClaudeInfo | null = null;
let usage: Usage[] = [];
let options: Record<string, AiOptions> = {};
let settingsTab: string | null = null; // aba aberta das configurações; null = fechadas
let slashItems: SlashCmd[] = [];
let slashActive = 0;

const els = {
  ais: $("ais"),
  convs: $("convs"),
  convsGroup: $("convs-group"),
  thread: $("thread"),
  scroll: $("scroll"),
  top: $("top"),
  title: $("title"),
  input: $<HTMLTextAreaElement>("input"),
  send: $<HTMLButtonElement>("send"),
  attach: $<HTMLButtonElement>("attach"),
  file: $<HTMLInputElement>("file"),
  attachments: $("attachments"),
  composer: $<HTMLFormElement>("composer"),
  kbd: $("kbd-hint"),
  drop: $("drop"),
  hint: $("ollama-hint"),
  slash: $("slash"),
  panel: $("panel"),
  cmds: $<HTMLButtonElement>("cmds"),
  mode: $<HTMLButtonElement>("mode"),
  box: document.querySelector<HTMLElement>(".composer .box")!,
  confirm: $<HTMLDialogElement>("confirm"),
  newBtn: $<HTMLButtonElement>("new"),
};

els.newBtn.innerHTML = `${icon.plus}<span>Nova conversa</span>`;
$("rescan").innerHTML = icon.refresh();
els.attach.innerHTML = icon.clip;
els.cmds.innerHTML = icon.command;

// ---------- tema ----------

function setTheme(t: string) {
  document.documentElement.dataset.theme = t;
  localStorage.setItem("orbia.tema", t);
  document.querySelectorAll<HTMLButtonElement>(".theme-card").forEach((b) => {
    b.setAttribute("aria-checked", String(b.dataset.t === t));
  });
}
setTheme(localStorage.getItem("orbia.tema") ?? "roxo");

// ---------- markdown ----------

marked.use({ gfm: true, breaks: true });

function md(text: string): string {
  const html = marked.parse(text, { async: false }) as string;
  return DOMPurify.sanitize(html, { FORBID_TAGS: ["style", "img", "form", "input"], FORBID_ATTR: ["style"] });
}

function decorateCode(root: HTMLElement) {
  root.querySelectorAll("pre").forEach((pre) => {
    const code = pre.querySelector("code");
    let lang = code?.className.match(/language-([\w+-]+)/)?.[1] ?? "";
    if (code) {
      // O highlight.js escapa o texto; o resultado só tem <span class="hljs-…">.
      const text = code.textContent ?? "";
      if (hljs.getLanguage(lang)) code.innerHTML = hljs.highlight(text, { language: lang, ignoreIllegals: true }).value;
      else if (text.length < 20000) {
        const r = hljs.highlightAuto(text);
        if (r.language && r.relevance > 4) {
          code.innerHTML = r.value;
          lang ||= r.language;
        }
      }
    }
    lang ||= "código";
    const wrap = document.createElement("div");
    wrap.className = "code";
    wrap.innerHTML = `<div class="code-head"><span>${esc(lang)}</span><button type="button" class="copy">${icon.copy}<span>Copiar</span></button></div>`;
    pre.replaceWith(wrap);
    wrap.append(pre);
  });
}

// ---------- barra lateral ----------

function aiSub(a: Ai) {
  return a.kind === "ollama" && a.images ? "Ollama · aceita imagens" : KIND[a.kind];
}

function renderSide() {
  els.newBtn.hidden = !current;
  if (scanning) {
    els.ais.innerHTML = `<li class="skeleton"></li><li class="skeleton"></li><li class="skeleton short"></li>`;
  } else if (!ais.length) {
    els.ais.innerHTML = `<li class="empty-row">Nenhuma encontrada.</li>`;
  } else {
    els.ais.innerHTML = ais
      .map(
        (a, i) => `<li><button type="button" class="ai" data-i="${i}" aria-current="${current?.ai.id === a.id}">
          <span class="dot"></span><span class="ai-text"><span class="name">${esc(a.label)}</span><span class="meta">${esc(aiSub(a))}</span></span>
        </button></li>`,
      )
      .join("");
    els.ais.querySelectorAll<HTMLButtonElement>(".ai").forEach((b) => (b.onclick = () => pickAi(ais[+b.dataset.i!])));
  }
  const noModels = !scanning && ollamaInstalled && ais.length > 0 && !ais.some((a) => a.kind === "ollama");
  els.hint.hidden = !noModels;
  if (noModels) els.hint.innerHTML = `O Ollama está instalado, mas sem modelos. Baixe um com <code>ollama pull llama3.2</code>`;

  els.convsGroup.hidden = !scanning && !ais.length && !summaries.length;
  els.convs.innerHTML = summaries.length
    ? summaries
        .map(
          (s, i) => `<li class="conv"><button type="button" class="conv-item" data-i="${i}" aria-current="${current?.id === s.id}" title="Conversa com ${esc(s.ai)}">
            <span class="conv-ai" aria-label="${esc(s.ai)}">${kindIcon[s.kind] ?? ""}</span><span class="name">${esc(s.title)}</span><span class="when">${when(s.updated)}</span></button>
            <button type="button" class="icon-btn small del" data-i="${i}" aria-label="Apagar conversa" title="Apagar conversa">${icon.trash}</button></li>`,
        )
        .join("")
    : `<li class="empty-row">Nenhuma ainda. Elas aparecem aqui.</li>`;
  els.convs.querySelectorAll<HTMLButtonElement>(".conv-item").forEach((b) => (b.onclick = () => openConv(summaries[+b.dataset.i!].id)));
  els.convs.querySelectorAll<HTMLButtonElement>(".del").forEach((b) => (b.onclick = () => deleteConv(summaries[+b.dataset.i!])));
}

function when(ms: number) {
  const d = new Date(ms);
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(new Date()) - day(d)) / 864e5);
  if (diff <= 0) return "hoje";
  if (diff === 1) return "ontem";
  if (diff < 7) return d.toLocaleDateString("pt-BR", { weekday: "short" }).replace(".", "");
  return d.toLocaleDateString("pt-BR", { day: "numeric", month: "short" }).replace(".", "");
}

// ---------- área principal ----------

function renderTop() {
  els.top.classList.toggle("bare", !current && !settingsTab);
  $("gear").classList.toggle("on", !!settingsTab);
  if (settingsTab) {
    els.title.innerHTML = `<button type="button" class="icon-btn back" id="back" aria-label="Voltar para a conversa" title="Voltar">${icon.back}</button>
      <strong>Configurações</strong><span class="pill">${current ? `${esc(current.ai.label)} · ${esc(KIND[current.ai.kind])}` : "Orbia"}</span>`;
    $("back").onclick = closeSettings;
    return;
  }
  els.title.innerHTML = current
    ? `<strong>${esc(current.ai.label)}</strong><span class="pill">${esc(KIND[current.ai.kind])} · ${
        [current.model ? modelName(current.model) : "", current.effort ? effortLabel(current.ai, current.effort) : ""]
          .filter(Boolean)
          .join(" · ") || (current.ai.kind === "ollama" ? "roda no seu PC" : "usa sua conta")
      }</span>`
    : "";
}

// ---------- visualizador de imagem ----------

const viewer = {
  el: $<HTMLDialogElement>("viewer"),
  img: $<HTMLImageElement>("viewer-img"),
  stage: $("viewer-stage"),
  list: [] as string[],
  i: 0,
};

/// Miniatura clicável: abre a imagem grande no visualizador.
function imageButton(src: string, alt: string, open: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "img-btn";
  b.setAttribute("aria-label", "Ver a imagem maior");
  const img = new Image();
  img.src = src;
  img.alt = alt;
  b.append(img);
  b.onclick = open;
  return b;
}

/// Ajusta a imagem para ocupar a tela inteira sem distorcer (amplia as pequenas também).
function fitViewer() {
  const { img, stage } = viewer;
  if (stage.classList.contains("real") || !img.naturalWidth) {
    img.style.width = img.style.height = "";
    return;
  }
  const cs = getComputedStyle(stage);
  const w = stage.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const h = stage.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  const k = Math.min(w / img.naturalWidth, h / img.naturalHeight);
  img.style.width = `${Math.floor(img.naturalWidth * k)}px`;
  img.style.height = `${Math.floor(img.naturalHeight * k)}px`;
}
viewer.img.onload = fitViewer;
window.addEventListener("resize", () => viewer.el.open && fitViewer());

function showViewer() {
  const many = viewer.list.length > 1;
  viewer.stage.classList.remove("real");
  viewer.img.src = viewer.list[viewer.i];
  fitViewer();
  $("viewer-prev").hidden = $("viewer-next").hidden = !many;
  $("viewer-hint").textContent = `${many ? `${viewer.i + 1} de ${viewer.list.length} · ← → trocam · ` : ""}Clique na imagem para ver no tamanho real · Esc fecha`;
}

function openViewer(list: string[], i: number) {
  viewer.list = list;
  viewer.i = i;
  viewer.el.showModal();
  showViewer(); // depois de abrir: o tamanho da área só existe com a janela aberta
}

function stepViewer(d: number) {
  if (viewer.list.length < 2) return;
  viewer.i = (viewer.i + d + viewer.list.length) % viewer.list.length;
  showViewer();
}

viewer.img.onclick = (e) => {
  e.stopPropagation();
  // Tamanho real: centraliza a rolagem no ponto clicado, para o zoom cair onde a pessoa olhava.
  const r = viewer.img.getBoundingClientRect();
  const fx = (e.clientX - r.left) / r.width;
  const fy = (e.clientY - r.top) / r.height;
  const real = viewer.stage.classList.toggle("real");
  fitViewer();
  if (real) {
    const st = viewer.stage;
    st.scrollLeft = fx * st.scrollWidth - st.clientWidth / 2;
    st.scrollTop = fy * st.scrollHeight - st.clientHeight / 2;
  }
};
$("viewer-close").innerHTML = svg('<path d="M6 6l12 12M18 6 6 18"/>', 18);
$("viewer-prev").innerHTML = svg('<path d="M15 18l-6-6 6-6"/>', 22);
$("viewer-next").innerHTML = svg('<path d="m9 18 6-6-6-6"/>', 22);
viewer.stage.onclick = () => viewer.el.close(); // clique fora da imagem fecha
$("viewer-close").onclick = () => viewer.el.close();
$("viewer-prev").onclick = () => stepViewer(-1);
$("viewer-next").onclick = () => stepViewer(1);
viewer.el.addEventListener("keydown", (e) => {
  if (e.key === "ArrowLeft") stepViewer(-1);
  if (e.key === "ArrowRight") stepViewer(1);
});

function msgEl(m: Msg): HTMLElement {
  const el = document.createElement("article");
  el.className = `msg ${m.role}${m.error ? " error" : ""}`;
  if (m.images.length) {
    const g = document.createElement("div");
    g.className = "imgs";
    m.images.forEach((src, i) => g.append(imageButton(src, "Imagem anexada", () => openViewer(m.images, i))));
    el.append(g);
  }
  if (m.files?.length) {
    const g = document.createElement("div");
    g.className = "files";
    m.files.forEach((f) => g.append(fileChip(f.name, f.size)));
    el.append(g);
  }
  const body = document.createElement("div");
  body.className = "body";
  fillBody(body, m);
  if (m.text || m.role === "assistant") el.append(body);
  return el;
}

function fillBody(body: HTMLElement, m: Msg) {
  if (m.error) {
    body.innerHTML = `<div class="err-head">${icon.alert}<span>A ferramenta devolveu um erro</span></div><pre class="err-text"></pre>`;
    body.querySelector(".err-text")!.textContent = m.text;
  } else if (m.role === "user") {
    body.textContent = m.text;
  } else {
    const thinkingNow = !!m.streaming && !m.text;
    body.innerHTML = m.thinking
      ? `<details class="reasoning"${m.showThinking ?? thinkingNow ? " open" : ""}><summary>${thinkingNow ? "Pensando…" : "Raciocínio"}</summary><div class="reasoning-body"></div></details><div class="answer"></div>`
      : `<div class="answer"></div>`;
    const details = body.querySelector<HTMLDetailsElement>(".reasoning");
    if (details) {
      body.querySelector(".reasoning-body")!.textContent = m.thinking!;
      details.ontoggle = () => (m.showThinking = details.open);
    }
    const answer = body.querySelector<HTMLElement>(".answer")!;
    // As perguntas do Claude entram no ponto da resposta em que apareceram.
    let pos = 0;
    for (const a of m.asks ?? []) {
      answer.insertAdjacentHTML("beforeend", md(m.text.slice(pos, a.at)));
      answer.append(askCard(a, m, () => fillBody(body, m)));
      pos = a.at;
    }
    answer.insertAdjacentHTML("beforeend", md(m.text.slice(pos)));
    decorateCode(answer);
    const waiting = m.asks?.some((a) => !a.answers);
    if (m.streaming && !waiting && !(thinkingNow && m.thinking)) {
      const tail = m.text ? `<span class="caret"></span>` : `<span class="thinking"><i></i><i></i><i></i></span>`;
      (answer.lastElementChild && answer.lastElementChild.tagName === "P" ? answer.lastElementChild : answer).insertAdjacentHTML("beforeend", tail);
    }
  }
}

const fmtSize = (n: number) =>
  n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1).replace(".", ",")} MB`;

function fileChip(name: string, size: number): HTMLElement {
  const d = document.createElement("div");
  d.className = "file-chip";
  const ext = name.includes(".") ? name.split(".").pop()!.slice(0, 5) : "";
  d.innerHTML = `<span class="file-ico">${icon.file}${ext ? `<b>${esc(ext)}</b>` : ""}</span><span class="file-text"><span class="file-name"></span><span class="file-size">${fmtSize(size)}</span></span>`;
  d.querySelector(".file-name")!.textContent = name;
  d.title = name;
  return d;
}

/// Cartão de uma pergunta do Claude: opções para escolher, resposta livre e pular.
function askCard(a: Ask, m: Msg, repaint: () => void): HTMLElement {
  const card = document.createElement("section");
  card.className = "ask";
  const qs = a.input?.questions ?? [];
  if (a.input?.plan != null && (a.answers || !m.streaming)) {
    card.classList.add("done", "plan");
    const ok = a.answers?.aprovado === "sim";
    card.innerHTML = `<details class="plan-done"><summary class="ask-head">${icon.ask}<span>${ok ? "Plano aprovado" : a.answers ? "Plano devolvido para ajuste" : "Plano sem resposta"}</span></summary><div class="plan-body"></div></details>${
      a.answers?.ajuste ? `<div class="ask-done"><span>Ajuste pedido:</span><strong></strong></div>` : ""
    }`;
    const b = card.querySelector<HTMLElement>(".plan-body")!;
    b.innerHTML = md(a.input.plan ?? "");
    decorateCode(b);
    const strong = card.querySelector(".ask-done strong");
    if (strong) strong.textContent = a.answers!.ajuste;
    return card;
  }
  if (a.answers || !m.streaming) {
    card.classList.add("done");
    const skipped = !a.answers || !Object.keys(a.answers).length;
    card.innerHTML = `<div class="ask-head">${icon.ask}<span>${a.answers ? (skipped ? "Pergunta pulada" : "Sua resposta") : "Ficou sem resposta"}</span></div>${
      skipped ? qs.map((q) => `<p class="ask-done-q">${esc(q.question)}</p>`).join("") : qs.map((q) => `<div class="ask-done"><span>${esc(q.question)}</span><strong>${esc(a.answers![q.question] ?? "—")}</strong></div>`).join("")
    }`;
    return card;
  }
  if (a.input?.plan != null) return planCard(card, a, repaint);
  a.sel ??= {};
  a.other ??= {};
  a.step ??= 0;
  const sel = a.sel, other = a.other;
  // Uma pergunta por vez: com várias, o cartão vira passos (1 de N) e não ocupa a tela toda.
  const step = Math.min(a.step, qs.length - 1);
  const q = qs[step];
  const last = step === qs.length - 1;
  const answered = (qi: number) => !!(sel[qi]?.length || other[qi]?.trim());
  const dots = qs.length > 1
    ? `<span class="ask-steps" aria-label="Pergunta ${step + 1} de ${qs.length}">${qs
        .map((_, i) => `<button type="button" class="ask-dot${i === step ? " on" : answered(i) ? " ok" : ""}" data-step="${i}" aria-label="Pergunta ${i + 1}"${i === step ? ' aria-current="step"' : ""}></button>`)
        .join("")}<span class="faint">${step + 1} de ${qs.length}</span></span>`
    : "";
  card.innerHTML = `<div class="ask-head">${icon.ask}<span>${qs.length > 1 ? `O Claude tem ${qs.length} perguntas` : "O Claude tem uma pergunta"}</span>${dots}</div>
    <fieldset class="ask-q"><legend>${q.header ? `<span class="ask-chip">${esc(q.header)}</span>` : ""}<span>${esc(q.question)}</span>${
      q.multiSelect ? `<span class="faint">pode marcar mais de uma</span>` : ""
    }</legend>
    <div class="ask-opts" role="${q.multiSelect ? "group" : "radiogroup"}">${(q.options ?? [])
      .map(
        (o) => `<button type="button" class="ask-opt" role="${q.multiSelect ? "checkbox" : "radio"}" data-label="${esc(o.label)}" aria-checked="${!!sel[step]?.includes(o.label)}">
        <span class="p-name">${esc(o.label)}</span>${o.description ? `<span class="p-desc">${esc(o.description)}</span>` : ""}</button>`,
      )
      .join("")}</div>
    <input class="s-input ask-other" placeholder="Outra resposta…" aria-label="Outra resposta para: ${esc(q.question)}" /></fieldset>
    <div class="s-row">${step > 0 ? `<button type="button" class="btn-sm ask-back">Voltar</button>` : ""}<button type="button" class="btn-sm primary ask-send">${last ? "Responder" : "Próxima"}</button><button type="button" class="btn-sm ask-skip">Pular</button><span class="s-status${a.err ? " err" : ""}"></span></div>`;
  card.querySelector(".s-status")!.textContent = a.err ?? "";
  const sendBtn = card.querySelector<HTMLButtonElement>(".ask-send")!;
  const sync = () => {
    card.querySelectorAll<HTMLButtonElement>(".ask-opt").forEach((b) => b.setAttribute("aria-checked", String(!!sel[step]?.includes(b.dataset.label!))));
    sendBtn.disabled = last ? !qs.every((_, i) => answered(i)) : !answered(step);
  };
  const go = (i: number) => {
    a.step = i;
    a.focus = true;
    repaint();
  };
  const reply = async (answers: Record<string, string> | null) => {
    card.querySelectorAll("button, input").forEach((x) => ((x as HTMLButtonElement).disabled = true));
    try {
      await invoke("answer", { id: current?.id, request: a.request, answers });
      a.answers = answers ?? {};
      a.err = undefined;
    } catch (e) {
      a.err = String(e);
    }
    repaint();
  };
  const next = () => {
    if (!last) return answered(step) && go(step + 1);
    const missing = qs.findIndex((_, i) => !answered(i));
    if (missing >= 0) return go(missing);
    reply(Object.fromEntries(qs.map((x, qi) => [x.question, other[qi]?.trim() || sel[qi].join(", ")])));
  };
  card.querySelectorAll<HTMLButtonElement>(".ask-opt").forEach(
    (b) =>
      (b.onclick = () => {
        const label = b.dataset.label!;
        if (q.multiSelect) {
          const cur = sel[step] ?? [];
          sel[step] = cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label];
          return sync();
        }
        sel[step] = [label];
        other[step] = "";
        input.value = "";
        sync();
        // Escolha única avança sozinha; na última pergunta (ou se for a única) já responde.
        setTimeout(next, qs.length > 1 ? 160 : 0);
      }),
  );
  const input = card.querySelector<HTMLInputElement>(".ask-other")!;
  input.value = other[step] ?? "";
  input.oninput = () => {
    other[step] = input.value;
    if (input.value.trim() && !q.multiSelect) sel[step] = [];
    sync();
  };
  input.onkeydown = (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      next();
    }
  };
  card.querySelectorAll<HTMLButtonElement>(".ask-dot").forEach((d) => (d.onclick = () => go(+d.dataset.step!)));
  card.querySelector<HTMLButtonElement>(".ask-back")?.addEventListener("click", () => go(step - 1));
  sendBtn.onclick = next;
  card.querySelector<HTMLButtonElement>(".ask-skip")!.onclick = () => reply(null);
  sync();
  if (a.focus) {
    a.focus = false;
    requestAnimationFrame(() => card.querySelector<HTMLElement>('.ask-opt[aria-checked="true"], .ask-opt')?.focus({ preventScroll: true }));
  }
  return card;
}

/// Plano pronto no modo Planejar: executar (o Claude passa para o modo Executar) ou pedir ajuste.
function planCard(card: HTMLElement, a: Ask, repaint: () => void): HTMLElement {
  card.classList.add("plan");
  card.innerHTML = `<div class="ask-head">${icon.ask}<span>Plano pronto para revisar</span></div><div class="plan-body"></div>
    <input class="s-input ask-other" placeholder="O que mudar no plano… (opcional)" aria-label="O que mudar no plano" />
    <div class="s-row"><button type="button" class="btn-sm primary plan-go">Executar o plano</button><button type="button" class="btn-sm plan-tweak">Continuar planejando</button><span class="s-status${a.err ? " err" : ""}"></span></div>`;
  const body = card.querySelector<HTMLElement>(".plan-body")!;
  body.innerHTML = md(a.input.plan ?? "");
  decorateCode(body);
  card.querySelector(".s-status")!.textContent = a.err ?? "";
  const input = card.querySelector<HTMLInputElement>(".ask-other")!;
  input.value = a.other?.[0] ?? "";
  input.oninput = () => ((a.other ??= {})[0] = input.value);
  const reply = async (answers: Record<string, string>) => {
    card.querySelectorAll("button, input").forEach((x) => ((x as HTMLButtonElement).disabled = true));
    try {
      await invoke("answer", { id: current?.id, request: a.request, answers });
      a.answers = answers;
      a.err = undefined;
      // Aprovado, o Claude segue no modo Executar; a conversa acompanha.
      if (answers.aprovado === "sim" && current) {
        current.mode = "acceptEdits";
        updateComposer();
      }
    } catch (e) {
      a.err = String(e);
    }
    repaint();
  };
  card.querySelector<HTMLButtonElement>(".plan-go")!.onclick = () => reply({ aprovado: "sim" });
  card.querySelector<HTMLButtonElement>(".plan-tweak")!.onclick = () => reply({ aprovado: "não", ajuste: input.value.trim() });
  input.onkeydown = (e) => {
    if (e.key === "Enter" && input.value.trim()) {
      e.preventDefault();
      reply({ aprovado: "não", ajuste: input.value.trim() });
    }
  };
  return card;
}

// A tela acompanha o fim da conversa enquanto a resposta chega, até a pessoa rolar para cima.
let follow = true;
let shown: Conv | null = null;
els.scroll.addEventListener("scroll", () => {
  follow = els.scroll.scrollHeight - els.scroll.scrollTop - els.scroll.clientHeight < 40;
});

function renderThread() {
  const t = els.thread;
  const keep = current && current === shown && !follow ? els.scroll.scrollTop : -1;
  shown = settingsTab ? null : current;
  t.innerHTML = "";
  t.className = "thread";
  els.composer.hidden = !current || !!settingsTab;
  if (settingsTab) {
    t.className = "thread settings-wrap";
    t.append(settingsView());
    return;
  }
  if (!current) {
    t.append(scanning ? scanState() : ais.length ? pickerState() : emptyState());
    return;
  }
  if (!current.messages.length) {
    const hello = document.createElement("div");
    hello.className = "hello";
    hello.innerHTML = `${logo("hero")}<h1>${esc(current.ai.label)}</h1><p>${esc(KIND[current.ai.kind])}. ${
      current.ai.images ? "Escreva uma mensagem ou anexe uma imagem ou arquivo para começar." : "Escreva uma mensagem ou anexe um arquivo para começar."
    }</p>`;
    t.append(hello);
  }
  for (const m of current.messages) t.append(msgEl(m));
  els.kbd.textContent = `Enter envia · Shift+Enter quebra a linha${
    current.ai.kind === "ollama" ? ` · tudo roda no seu computador${localSkills.length ? " · / mostra as skills" : ""}` : current.ai.kind === "claude" ? " · / mostra os comandos e skills" : ""
  }`;
  updateComposer();
  if (keep < 0) {
    follow = true;
    els.scroll.scrollTop = els.scroll.scrollHeight;
  } else els.scroll.scrollTop = keep;
}

function scanState(): HTMLElement {
  const d = document.createElement("div");
  d.className = "center";
  d.innerHTML = `${logo("hero spin")}<h1>Procurando IAs no seu PC…</h1><p>Ollama, Claude Code, Gemini CLI e Codex.</p>`;
  return d;
}

function pickerState(): HTMLElement {
  const d = document.createElement("div");
  d.className = "center picker";
  const allLocal = ais.every((a) => a.kind === "ollama");
  const n = ais.length;
  const missing = ["claude", "gemini", "codex"].filter((k) => !ais.some((a) => a.kind === k));
  d.innerHTML = `<div class="picker-head">${logo("hero")}
      <h1>Com qual IA você quer conversar?</h1>
      <p>${n === 1 ? "Encontramos 1" : `Encontramos ${n}`} no seu computador.${allLocal ? " Nada sai daqui." : ""}</p></div>
    <div class="cards">${ais
      .map((a, i) => {
        const tags = [a.images ? "aceita imagens" : "", a.kind === "ollama" ? "local" : "sua conta"].filter(Boolean);
        return `<button type="button" class="card" data-i="${i}">
          <span class="card-head"><span class="letter">${esc(a.label[0].toUpperCase())}</span>
          <span class="ai-text"><span class="name">${esc(a.label)}</span><span class="meta">${esc(KIND[a.kind])}</span></span></span>
          <span class="tags">${tags.map((t) => `<span>${t}</span>`).join("")}</span></button>`;
      })
      .join("")}</div>
    ${
      missing.length
        ? `<p class="missing">${missing.map((k) => `<a href="${INSTALL[k]}">${KIND[k].replace("OpenAI ", "")}</a>`).join(", ")} ${
            missing.length === 1 ? "não foi encontrado." : "não foram encontrados."
          } O link mostra como instalar.</p>`
        : ""
    }`;
  d.querySelectorAll<HTMLButtonElement>(".card").forEach((b) => (b.onclick = () => pickAi(ais[+b.dataset.i!])));
  return d;
}

function cmdBox(cmd: string) {
  return `<div class="cmd"><code>${esc(cmd)}</code><button type="button" class="copy plain">Copiar</button></div>`;
}

function emptyState(): HTMLElement {
  const d = document.createElement("div");
  d.className = "onboard";
  const install = ollamaInstalled
    ? ""
    : WINDOWS
      ? `<li><span class="num">1</span><div><span class="step">Instale o Ollama</span><span class="note">Baixe o instalador em <a href="https://ollama.com/download">ollama.com/download</a> e abra.</span></div></li>`
      : `<li><span class="num">1</span><div><span class="step">Instale o Ollama</span>${cmdBox("curl -fsSL https://ollama.com/install.sh | sh")}<span class="note">No Windows: baixe o instalador em ollama.com/download.</span></div></li>`;
  d.innerHTML = `<div class="onboard-head">${logo("hero empty")}
      <h1>Nenhuma IA no seu computador ainda</h1>
      <p>${
        ollamaInstalled
          ? "O Ollama está instalado, mas ainda não tem nenhum modelo. Baixe um e ele aparece aqui."
          : "O Orbia conversa com as IAs que já estão instaladas. O jeito mais rápido de ter uma é o Ollama, que roda modelos aqui mesmo, sem internet depois do download."
      }</p></div>
    <ol class="steps">${install}
      <li><span class="num">${ollamaInstalled ? 1 : 2}</span><div><span class="step">Baixe um modelo (uns 2 GB)</span>${cmdBox("ollama pull llama3.2")}</div></li>
    </ol>
    <div class="onboard-foot"><button type="button" class="btn" id="again">${icon.refresh(16)}<span>Procurar de novo</span></button>
      <span>Também funciona com Claude Code, Gemini CLI e Codex.</span></div>`;
  d.querySelector<HTMLButtonElement>("#again")!.onclick = rescan;
  return d;
}

function updateComposer() {
  const busy = !!current?.busy;
  els.send.innerHTML = busy ? `${icon.stop}<span>Parar</span>` : icon.up;
  els.send.setAttribute("aria-label", busy ? "Parar" : "Enviar");
  els.send.classList.toggle("stop", busy);
  els.send.disabled = !busy && !els.input.value.trim() && !pending.length;
  els.cmds.hidden = !(current?.ai.kind === "claude" || effortLevels(current?.ai).length);
  const claude = current?.ai.kind === "claude";
  els.mode.hidden = !claude;
  const md = modeOf(current);
  els.box.dataset.mode = claude ? md.id : "";
  els.mode.dataset.mode = md.id;
  els.mode.innerHTML = `<i></i><span>${md.name}</span>`;
  els.mode.title = `Modo ${md.name}: ${md.desc} Shift+Tab troca.`;
  els.mode.setAttribute("aria-label", `Modo ${md.name}. Clique ou Shift+Tab para trocar.`);
  els.attach.disabled = !current;
  els.attach.title = current?.ai.images ? "Anexar imagens e arquivos (PDF, Word, Excel…)" : "Anexar arquivos (PDF, Word, Excel, texto…)";
  els.attachments.innerHTML = "";
  const imgs = pending.filter((p) => p.image);
  pending.forEach((p, i) => {
    const d = p.image ? document.createElement("div") : fileChip(p.name, p.size);
    if (p.image) {
      d.className = "thumb";
      d.append(imageButton(p.data, p.name || "Anexo", () => openViewer(imgs.map((x) => x.data), imgs.indexOf(p))));
    } else d.classList.add("removable");
    const rm = document.createElement("button");
    rm.type = "button";
    rm.className = "rm";
    rm.setAttribute("aria-label", `Remover ${p.name || "anexo"}`);
    rm.innerHTML = icon.x;
    rm.onclick = () => {
      pending.splice(i, 1);
      updateComposer();
    };
    d.append(rm);
    els.attachments.append(d);
  });
}

function modeCards(value: string | null | undefined): string {
  const v = value ?? MODES[0].id;
  return MODES.map(
    (m) => `<button type="button" class="model mode-card" data-mode="${m.id}" aria-pressed="${m.id === v}"><span class="p-name"><i class="mode-dot"></i>${m.name}</span><span class="p-desc">${esc(m.desc)}</span></button>`,
  ).join("");
}

/// Troca o modo da conversa. O Pass pede confirmação, porque libera tudo.
async function setMode(id: string, target: { mode?: string | null } | null = current): Promise<boolean> {
  if (!target) return false;
  if (id === "bypassPermissions" && target.mode !== id) {
    const ok = await ask(
      "No modo Pass o Claude roda comandos e mexe em arquivos sem pedir permissão, inclusive fora da pasta da conversa. Use só quando confiar no que pediu.",
      "Ligar o modo Pass?",
      "Ligar Pass",
    );
    if (!ok) return false;
  }
  target.mode = id;
  updateComposer();
  if (!els.panel.hidden) renderPanel();
  return true;
}
const cycleMode = () => {
  const i = MODES.indexOf(modeOf(current));
  setMode(MODES[(i + 1) % MODES.length].id);
};
els.mode.onclick = cycleMode;

function renderAll() {
  closeSlash();
  closePanel();
  renderSide();
  renderTop();
  renderThread();
}

// ---------- ações ----------

async function rescan() {
  scanning = true;
  renderSide();
  if (!current) renderThread();
  const r = await invoke<{ ais: Ai[]; ollama_installed: boolean }>("scan");
  ais = r.ais;
  ollamaInstalled = r.ollama_installed;
  scanning = false;
  renderAll();
  if (ais.some((a) => a.kind === "ollama")) loadLocalSkills();
  if (ais.some((a) => a.kind === "codex")) invoke<ToolEffort>("tool_effort", { kind: "codex" }).then((t) => (toolEffort.codex = t));
  if (ais.some((a) => a.kind === "claude")) {
    slashCmds = null;
    loadClaudeInfo();
  }
}

/// Lista de skills, plugins e MCPs do Claude Code (roda `/cost` local; leva alguns segundos).
async function loadClaudeInfo() {
  const r = await invoke<ClaudeInfo>("commands");
  claudeInfo = r;
  slashCmds = r.commands;
  claudeModel = r.model;
  toolEffort.claude = await invoke<ToolEffort>("tool_effort", { kind: "claude" });
  usage = r.usage;
  renderUsage();
  updateSlash();
  if (settingsTab && current?.ai.kind === "claude") renderThread();
}

async function loadSummaries() {
  summaries = await invoke<Summary[]>("list_conversations");
  renderSide();
}

function pickAi(a: Ai) {
  const model = options[a.id]?.model ?? null;
  const effort = options[a.id]?.effort ?? null;
  const mode = options[a.id]?.mode ?? null;
  if (current && !current.id && !current.busy) Object.assign(current, { ai: a, model, effort, mode });
  else current = { id: null, ai: a, messages: [], model, effort, mode };
  pending = pending.map((p) => ({ ...p, image: a.images && p.data.startsWith("data:image/") }));
  // Com as configurações abertas, trocar de IA mostra as configurações da nova IA.
  if (settingsTab && !tabsFor(a).some(([id]) => id === settingsTab)) settingsTab = "geral";
  renderAll();
  if (!settingsTab) els.input.focus();
}

// Conversas respondendo agora: voltar a uma delas mostra a resposta ao vivo, não o arquivo.
const live = new Map<string, Conv>();

async function openConv(id: string) {
  if (current?.id === id) return;
  const running = live.get(id);
  if (running) {
    current = running;
    pending = [];
    settingsTab = null;
    return renderAll();
  }
  const c = await invoke<Conv>("load_conversation", { id });
  current = { id: c.id, ai: c.ai, messages: c.messages, model: c.model, effort: c.effort, mode: c.mode };
  pending = [];
  settingsTab = null;
  renderAll();
}

function ask(text: string, title = "Apagar esta conversa?", okLabel = "Apagar conversa"): Promise<boolean> {
  $("confirm-title").textContent = title;
  els.confirm.querySelector<HTMLButtonElement>(".btn-danger")!.textContent = okLabel;
  $("confirm-text").textContent = text;
  els.confirm.returnValue = "";
  els.confirm.showModal();
  return new Promise((ok) => els.confirm.addEventListener("close", () => ok(els.confirm.returnValue === "ok"), { once: true }));
}
// Clique fora da caixa cancela.
els.confirm.addEventListener("click", (e) => {
  if (e.target === els.confirm) els.confirm.close("cancel");
});

async function deleteConv(s: Summary) {
  if (!(await ask(`“${s.title}” e as imagens anexadas a ela saem do seu computador. Não dá para desfazer.`))) return;
  await invoke("delete_conversation", { id: s.id });
  if (current?.id === s.id) current = null;
  await loadSummaries();
  renderAll();
}

async function send() {
  const conv = current;
  if (!conv) return;
  if (conv.busy) {
    if (conv.id) await invoke("stop", { id: conv.id });
    return;
  }
  const text = els.input.value.trim();
  if (!text && !pending.length) return;
  if (!pending.length && localCommand(text)) return;
  const att = pending;
  const reply: Msg = { role: "assistant", text: "", images: [], streaming: true };
  conv.messages.push(
    {
      role: "user",
      text,
      images: att.filter((p) => p.image).map((p) => p.data),
      files: att.filter((p) => !p.image).map((p) => ({ name: p.name, size: p.size, kind: "" })),
    },
    reply,
  );
  conv.busy = true;
  els.input.value = "";
  autosize();
  pending = [];
  follow = true;
  renderThread();

  let frame = 0;
  const paint = () => {
    frame = 0;
    if (current !== conv) return;
    const body = els.thread.querySelectorAll<HTMLElement>(".msg.assistant .body");
    const last = body[body.length - 1];
    if (last) fillBody(last, reply);
    if (follow) els.scroll.scrollTop = els.scroll.scrollHeight;
  };
  const ch = new Channel<Ev>();
  ch.onmessage = (ev) => {
    if (ev.type === "delta" || ev.type === "thinking") {
      if (ev.type === "delta") reply.text += ev.text;
      else reply.thinking = (reply.thinking ?? "") + ev.text;
      if (!frame) frame = requestAnimationFrame(paint);
      return;
    }
    if (ev.type === "model") {
      conv.model = ev.model;
      if (current === conv) {
        renderTop();
        if (!els.panel.hidden) renderPanel();
      }
      return;
    }
    if (ev.type === "ask") {
      (reply.asks ??= []).push({ at: ev.at, request: ev.request, input: ev.input, answers: null });
      if (!frame) frame = requestAnimationFrame(paint);
      return;
    }
    if (ev.type === "error") {
      conv.messages.push({ role: "assistant", text: ev.text, images: [], error: true });
    } else {
      reply.streaming = false;
      conv.busy = false;
      if (conv.id) live.delete(conv.id);
      if (!reply.text && !reply.thinking && !reply.asks?.length) conv.messages.splice(conv.messages.indexOf(reply), 1);
      loadSummaries();
      if (conv.ai.kind === "claude") loadUsage();
    }
    if (current === conv) renderThread();
  };
  try {
    conv.id = await invoke<string>("send", { convId: conv.id, ai: conv.ai, text, attachments: att.map((p) => ({ data: p.data, name: p.name })), model: conv.model ?? null, effort: conv.effort ?? null, mode: conv.ai.kind === "claude" ? modeOf(conv).id : null, onEvent: ch });
    if (conv.busy) live.set(conv.id, conv);
    loadSummaries();
  } catch (e) {
    conv.busy = false;
    conv.messages.splice(conv.messages.indexOf(reply), 1);
    conv.messages.push({ role: "assistant", text: String(e), images: [], error: true });
    if (current === conv) renderThread();
  }
}

// ---------- anexos ----------

const IMAGES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const MAX_FILE = 25 * 1024 * 1024; // igual a files::MAX_BYTES

function addFiles(files: Iterable<File>) {
  if (!current) return;
  for (const f of files) {
    if (f.size > MAX_FILE) {
      flash(`“${f.name}” passa de 25 MB`);
      continue;
    }
    const r = new FileReader();
    r.onload = () => {
      pending.push({ data: r.result as string, name: f.name, size: f.size, image: !!current?.ai.images && IMAGES.includes(f.type) });
      updateComposer();
    };
    r.readAsDataURL(f);
  }
}

els.attach.onclick = () => els.file.click();
els.file.onchange = () => {
  addFiles(els.file.files ?? []);
  els.file.value = "";
};
// Colar arquivo ou imagem (print, imagem copiada do navegador ou de outro app) vira anexo, como nos outros chats.
document.addEventListener("paste", async (e) => {
  if (!current || els.composer.hidden) return;
  const dt = e.clipboardData;
  const files = [...(dt?.items ?? [])]
    .filter((i) => i.kind === "file")
    .map((i) => i.getAsFile())
    .filter((f): f is File => !!f);
  if (files.length) {
    e.preventDefault();
    return addFiles(files);
  }
  const text = dt?.getData("text/plain") ?? "";
  const image = !!dt?.types.some((t) => t.startsWith("image/"));
  if (text && !image) return; // texto comum: o campo cola sozinho
  // O WebKitGTK nem sempre entrega a imagem no evento; o backend lê a área de transferência do sistema.
  e.preventDefault();
  const data = await invoke<string | null>("clipboard_image");
  if (data) {
    pending.push({ data, name: "imagem colada.png", size: Math.round((data.length * 3) / 4), image: !!current.ai.images });
    updateComposer();
  } else if (text) {
    els.input.setRangeText(text, els.input.selectionStart, els.input.selectionEnd, "end");
    autosize();
  } else if (image) flash("Não consegui ler a imagem copiada");
  els.input.focus();
});

function flash(text: string) {
  els.kbd.textContent = text;
  els.kbd.classList.add("warn");
  setTimeout(() => {
    els.kbd.classList.remove("warn");
    if (current) renderThread();
  }, 2400);
}
let dragDepth = 0;
const main = document.querySelector<HTMLElement>(".main")!;
main.addEventListener("dragenter", (e) => {
  if (!current || !e.dataTransfer?.types.includes("Files")) return;
  dragDepth++;
  els.drop.hidden = false;
});
main.addEventListener("dragleave", () => {
  if (--dragDepth <= 0) {
    dragDepth = 0;
    els.drop.hidden = true;
  }
});
main.addEventListener("dragover", (e) => e.preventDefault());
main.addEventListener("drop", (e) => {
  e.preventDefault();
  dragDepth = 0;
  els.drop.hidden = true;
  addFiles(e.dataTransfer?.files ?? []);
});

// ---------- menu de comandos com / ----------

// Comandos que o Orbia mesmo atende: no Claude Code eles só funcionam dentro do terminal.
const LOCAL_CMDS: SlashCmd[] = [
  { name: "model", description: "Troca o modelo desta conversa. Ex.: /model opus 4.8", skill: false },
  { name: "effort", description: "Troca o esforço desta conversa. Ex.: /effort high", skill: false },
  { name: "clear", description: "Começa uma conversa nova com o Claude", skill: false },
];

/// Atende `/model`, `/effort` e `/clear`. Devolve false se o texto não for um deles.
function localCommand(text: string): boolean {
  const m = text.match(/^\/(model|effort|clear)(?:\s+(.+))?$/i);
  if (!m || current?.ai.kind !== "claude") return false;
  const cmd = m[1].toLowerCase();
  const arg = (m[2] ?? "").trim().toLowerCase();
  if (cmd === "model" && arg) {
    const id = arg.replace(/[\s.]+/g, "-");
    const all = [...MODELS.map((x) => x.id), ...VERSIONS, ...myModels];
    const found = ["padrão", "padrao", "default"].includes(arg) ? null : all.find((x) => x && [arg, id, `claude-${id}`].includes(x.toLowerCase()));
    if (found === undefined) {
      flash(`Não conheço o modelo “${arg}”. Use /model para ver a lista`);
      return true;
    }
    current.model = found;
  } else if (cmd === "effort" && arg) {
    if (!effortLevels(current.ai).includes(arg)) {
      flash(`Esforços: ${effortLevels(current.ai).join(", ")}`);
      return true;
    }
    current.effort = arg;
  }
  els.input.value = "";
  closeSlash();
  autosize();
  if (cmd === "clear") pickAi(current.ai);
  else {
    updateComposer();
    renderTop();
    if (!arg) openPanel();
    else flash(cmd === "model" ? `Modelo: ${current.model ? modelName(current.model) : "padrão"}` : `Esforço: ${arg}`);
  }
  return true;
}

/// O que o "/" lista: comandos e skills do Claude Code ou, nas IAs locais, as skills do Orbia.
function slashSource(): SlashCmd[] | null {
  if (current?.ai.kind === "claude") return slashCmds && [...LOCAL_CMDS, ...slashCmds.filter((c) => !c.skill), ...slashCmds.filter((c) => c.skill)];
  return localSkills.map((s) => ({ ...s, skill: true }));
}

function updateSlash() {
  const local = current?.ai.kind === "ollama";
  const m = current?.ai.kind === "claude" || (local && localSkills.length) ? els.input.value.match(/^\/(\S*)$/) : null;
  if (!m) return closeSlash();
  const q = m[1].toLowerCase();
  const slashCmds = slashSource();
  if (slashCmds) {
    const rank = (c: SlashCmd) => {
      const n = c.name.toLowerCase();
      const short = n.includes(":") ? n.split(":")[1] : n;
      return n.startsWith(q) || short.startsWith(q) ? 0 : n.includes(q) ? 1 : c.description.toLowerCase().includes(q) ? 2 : 3;
    };
    slashItems = slashCmds.map((c) => ({ c, r: rank(c) })).filter((x) => x.r < 3).sort((a, b) => a.r - b.r).map((x) => x.c);
    if (!slashItems.length) return closeSlash();
    slashActive = Math.min(slashActive, slashItems.length - 1);
  }
  els.slash.innerHTML = slashCmds
    ? slashItems
        .map((c, i) => {
          const [ns, name] = c.name.includes(":") ? [c.name.split(":")[0] + ":", c.name.split(":")[1]] : ["", c.name];
          return `<div class="slash-item" role="option" id="slash-${i}" data-i="${i}" aria-selected="${i === slashActive}">
            <span class="slash-name">/${ns ? `<span class="ns">${esc(ns)}</span>` : ""}${esc(name)}</span>
            <span class="slash-desc">${esc(c.description)}</span></div>`;
        })
        .join("")
    : `<div class="slash-loading">Carregando os comandos e skills do Claude Code…</div>`;
  els.slash.hidden = false;
  els.input.setAttribute("aria-expanded", "true");
  els.input.setAttribute("aria-activedescendant", slashCmds ? `slash-${slashActive}` : "");
  els.slash.querySelector(`#slash-${slashActive}`)?.scrollIntoView({ block: "nearest" });
}

function closeSlash() {
  els.slash.hidden = true;
  slashItems = [];
  slashActive = 0;
  els.input.setAttribute("aria-expanded", "false");
  els.input.removeAttribute("aria-activedescendant");
}

function pickSlash(i: number) {
  const c = slashItems[i];
  if (!c) return;
  els.input.value = `/${c.name} `;
  closeSlash();
  autosize();
  updateComposer();
  els.input.focus();
}

els.slash.addEventListener("mousedown", (e) => e.preventDefault()); // não tira o foco do campo
els.slash.addEventListener("click", (e) => {
  const item = (e.target as HTMLElement).closest<HTMLElement>(".slash-item");
  if (item) pickSlash(+item.dataset.i!);
});
els.input.addEventListener("blur", closeSlash);

// ---------- configurações ----------

const THEMES: [string, string][] = [
  ["roxo", "Roxo"],
  ["azul", "Azul"],
  ["branco", "Branco"],
  ["preto", "Preto"],
];
// `local`: skill do Orbia para IAs locais (Ollama); senão do Claude Code.
let editing: { name: string; isNew: boolean; content: string; local?: boolean } | null = null;

type SkillInfo = { name: string; description: string };
let localSkills: SkillInfo[] = [];
let claudeSkillsToCopy: SkillInfo[] = [];
async function loadLocalSkills() {
  const r = await invoke<{ skills: SkillInfo[]; claude: SkillInfo[] }>("local_skills");
  localSkills = r.skills;
  claudeSkillsToCopy = r.claude;
}

function tabsFor(a: Ai | undefined): [string, string][] {
  if (a?.kind === "claude") return [["geral", "Geral"], ["conta", "Conta"], ["skills", "Skills"], ["plugins", "Plugins"], ["mcps", "MCPs"], ["regras", "Regras"]];
  if (a?.kind === "ollama") return [["geral", "Geral"], ["modelo", "Modelo"], ["skills", "Skills"], ["conta", "Conta"]];
  return [["geral", "Geral"], ["conta", "Conta"]];
}

function openSettings() {
  settingsTab = "geral";
  editing = null;
  renderAll();
}

function closeSettings() {
  settingsTab = null;
  editing = null;
  renderAll();
}

function opts(): AiOptions {
  return {
    model: null,
    effort: null,
    system: "",
    temperature: null,
    num_ctx: null,
    num_predict: null,
    seed: null,
    top_k: null,
    top_p: null,
    min_p: null,
    repeat_penalty: null,
    keep_alive: null,
    json: false,
    mode: null,
    skills: [],
    ...(current ? options[current.ai.id] : {}),
  };
}

async function saveDefaultEffort(e: string | null) {
  await saveOpts({ effort: e });
  if (current && !current.id) current.effort = e;
  renderTop();
}

async function saveOpts(patch: Partial<AiOptions>): Promise<AiOptions | undefined> {
  if (!current) return;
  options[current.ai.id] = await invoke<AiOptions>("set_options", { aiId: current.ai.id, options: { ...opts(), ...patch } });
  return options[current.ai.id];
}

/// Mostra o resultado de uma ação ao lado do botão.
function status(el: Element | null, text: string, kind: "ok" | "err" | "" = "") {
  if (!el) return;
  el.textContent = text;
  el.className = `s-status ${kind}`;
}

function settingsView(): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "settings";
  const tabs = tabsFor(current?.ai);
  wrap.innerHTML = `<nav class="tabs" role="tablist" aria-label="Seções">${tabs
    .map(([id, name]) => `<button type="button" role="tab" data-tab="${id}" aria-selected="${id === settingsTab}">${name}</button>`)
    .join("")}</nav><div class="tab-body" role="tabpanel"></div>`;
  wrap.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach(
    (b) =>
      (b.onclick = () => {
        settingsTab = b.dataset.tab!;
        editing = null;
        renderThread();
      }),
  );
  const body = wrap.querySelector<HTMLElement>(".tab-body")!;
  const render: Record<string, (b: HTMLElement) => unknown> = { geral: tabGeral, skills: tabSkills, plugins: tabSkills, mcps: tabMcps, regras: tabRegras, modelo: tabModelo, conta: tabConta };
  if (settingsTab === "skills" && current?.ai.kind === "ollama") render.skills = tabLocalSkills;
  render[settingsTab ?? "geral"]?.(body);
  return wrap;
}

// ---------- aba Conta ----------

const accounts: Record<string, Account> = {}; // cache por tipo de IA; some depois de entrar ou sair
let login: { kind: string; log: string; done: boolean; ok: boolean; err?: string } | null = null;

async function tabConta(body: HTMLElement) {
  const kind = current!.ai.kind;
  body.innerHTML = `<section class="s-card" id="acct"><h3>Conta do ${esc(KIND[kind])}</h3><p class="p-help">Verificando o login…</p></section>`;
  let acc = accounts[kind];
  if (!acc) {
    try {
      acc = accounts[kind] = await invoke<Account>("account", { kind });
    } catch (e) {
      body.querySelector(".p-help")!.textContent = String(e);
      return;
    }
  }
  if (settingsTab !== "conta" || current?.ai.kind !== kind) return;
  const claude = kind === "claude";
  const busy = login?.kind === kind && !login.done;
  body.innerHTML = `<section class="s-card" id="acct">
      <div class="acct-head"><h3>Conta do ${esc(KIND[kind])}</h3><span class="badge ${acc.logged_in ? "ok" : ""}"><i></i>${acc.logged_in ? "Com login" : "Sem login"}</span></div>
      ${acc.facts.length ? `<div class="facts acct-facts">${acc.facts.map(([l, v]) => `<div><span>${esc(l)}</span><strong>${esc(v)}</strong></div>`).join("")}</div>` : ""}
      ${acc.note ? `<p class="p-help acct-note">${esc(acc.note)}</p>` : ""}
      <div class="s-row">${
        acc.can_login && !busy
          ? `<button type="button" class="btn-sm primary" data-login="">${acc.logged_in ? "Trocar de conta" : "Entrar"}</button>${
              claude ? `<button type="button" class="btn-sm" data-login="console">Entrar com o Console (API)</button>` : ""
            }${acc.logged_in ? `<button type="button" class="btn-sm danger" id="logout">Sair</button>` : ""}`
          : ""
      }<button type="button" class="btn-sm" id="acct-refresh">Verificar de novo</button><span class="s-status" id="acct-status"></span></div>
    </section>
    ${login?.kind === kind ? `<section class="s-card login-box" id="login-box"></section>` : ""}`;
  if (claude) body.querySelector(".acct-note")?.remove();
  const box = body.querySelector<HTMLElement>("#login-box");
  if (box) renderLogin(box);
  body.querySelectorAll<HTMLButtonElement>("[data-login]").forEach((b) => (b.onclick = () => startLogin(kind, b.dataset.login === "console")));
  body.querySelector<HTMLButtonElement>("#acct-refresh")!.onclick = () => {
    delete accounts[kind];
    renderThread();
  };
  const out = body.querySelector<HTMLButtonElement>("#logout");
  if (out)
    out.onclick = async () => {
      if (!(await ask(`O ${KIND[kind]} vai pedir login de novo, aqui e no terminal.`, "Sair da conta?", "Sair"))) return;
      try {
        await invoke("logout", { kind });
        delete accounts[kind];
        login = null;
        renderThread();
      } catch (e) {
        status(body.querySelector("#acct-status"), String(e), "err");
      }
    };
}

function renderLogin(box: HTMLElement) {
  const l = login!;
  const url = [...l.log.matchAll(/https?:\/\/[^\s"'<>]+/g)].pop()?.[0];
  const help = l.done
    ? l.ok
      ? "Pronto, login feito."
      : "O login não terminou. Veja a mensagem abaixo e tente de novo."
    : "O navegador deve abrir sozinho. Se não abrir, use o botão. Se a página mostrar um código, cole aqui.";
  box.innerHTML = `<h3>${l.done ? (l.ok ? "Login feito" : "Login não concluído") : "Fazendo login…"}</h3><p class="p-help">${help}</p>
    ${url && !l.done ? `<div class="s-row login-url"><button type="button" class="btn-sm" id="open-url">${icon.link}<span>Abrir no navegador</span></button></div>` : ""}
    ${!l.done ? `<div class="s-row"><input class="s-input" id="login-code" placeholder="Código da página de login" aria-label="Código da página de login" autocomplete="off" /><button type="button" class="btn-sm primary" id="send-code">Enviar código</button><button type="button" class="btn-sm" id="cancel-login">Cancelar</button></div>` : ""}
    <pre class="login-log"></pre>${l.err ? `<p class="s-status err"></p>` : ""}`;
  box.querySelector(".login-log")!.textContent = l.log.trim() || "…";
  if (l.err) box.querySelector(".s-status.err")!.textContent = l.err;
  const openBtn = box.querySelector<HTMLButtonElement>("#open-url");
  if (openBtn && url) openBtn.onclick = () => openUrl(url);
  const code = box.querySelector<HTMLInputElement>("#login-code");
  const sendCode = async () => {
    if (!code?.value.trim()) return;
    try {
      await invoke("login_input", { text: code.value });
      l.log += "\n(código enviado)\n";
      code.value = "";
    } catch (e) {
      l.err = String(e);
    }
    renderLogin(box);
  };
  if (code) {
    code.onkeydown = (e) => e.key === "Enter" && (e.preventDefault(), sendCode());
    box.querySelector<HTMLButtonElement>("#send-code")!.onclick = sendCode;
    box.querySelector<HTMLButtonElement>("#cancel-login")!.onclick = async () => {
      await invoke("login_cancel");
      login = null;
      renderThread();
    };
  }
}

async function startLogin(kind: string, consoleMode: boolean) {
  login = { kind, log: "", done: false, ok: false };
  const ch = new Channel<{ text: string; done: boolean; ok: boolean }>();
  ch.onmessage = (ev) => {
    if (login?.kind !== kind) return;
    login.log += ev.text;
    if (ev.done) {
      Object.assign(login, { done: true, ok: ev.ok });
      delete accounts[kind];
      if (kind === "claude") loadClaudeInfo();
    }
    const box = document.querySelector<HTMLElement>("#login-box");
    if (ev.done || !box) {
      if (settingsTab === "conta" && current?.ai.kind === kind) renderThread();
    } else if (!box.querySelector("#login-code:focus")) renderLogin(box);
    else box.querySelector(".login-log")!.textContent = login.log.trim();
  };
  renderThread();
  try {
    await invoke("login", { kind, console: consoleMode, onEvent: ch });
  } catch (e) {
    Object.assign(login, { done: true, ok: false, err: String(e) });
    renderThread();
  }
}

function tabGeral(body: HTMLElement) {
  const a = current?.ai;
  const o = opts();
  body.innerHTML = `<section class="s-card"><h3>Tema</h3><p class="p-help">Vale para o app todo.</p>
    <div class="theme-grid" role="radiogroup" aria-label="Tema">${THEMES.map(
      ([id, name]) => `<button type="button" role="radio" class="theme-card" data-t="${id}" aria-checked="${document.documentElement.dataset.theme === id}">
        <span class="theme-swatch t-${id}"><i></i><i></i><i></i></span><span>${name}</span></button>`,
    ).join("")}</div></section>
    ${
      a?.kind === "claude"
        ? `<section class="s-card"><h3>Modelo padrão</h3><p class="p-help">Usado nas conversas novas com o Claude. Em cada conversa dá para trocar pelo botão ⌘ ao lado do clipe.</p>
        ${modelPicker(o.model)}</section>
      <section class="s-card"><h3>Esforço padrão</h3><p class="p-help">Quanto o Claude pensa antes de responder, nas conversas novas. Em cada conversa dá para trocar pelo botão ⌘.</p>
        <div id="def-effort">${effortPicker(a, o.effort, o.model)}</div></section>
      <section class="s-card"><h3>Modo padrão</h3><p class="p-help">Usado nas conversas novas com o Claude. Na conversa, o botão de modo ao lado do ⌘ (ou Shift+Tab) troca.</p>
        <div class="modes" id="def-mode">${modeCards(o.mode)}</div></section>
      <section class="s-card"><h3>Instrução extra</h3><p class="p-help">O Orbia acrescenta este texto às instruções do Claude, só nas conversas feitas aqui. Para valer também no terminal, use a aba Regras.</p>
        <textarea class="s-text" id="opt-system" rows="4" placeholder="Ex.: Responda sempre em português, de forma curta."></textarea>
        <div class="s-row"><button type="button" class="btn-sm primary" id="save-system">Salvar</button><span class="s-status"></span></div></section>`
        : ""
    }
    ${
      a?.kind === "codex"
        ? `<section class="s-card"><h3>Esforço padrão</h3><p class="p-help">Quanto o Codex pensa antes de responder, nas conversas novas.</p><div id="def-effort">${effortPicker(a, o.effort)}</div></section>`
        : ""
    }
    ${
      a && (a.kind === "gemini" || a.kind === "codex")
        ? `<section class="s-card"><h3>${esc(KIND[a.kind])}</h3><p class="p-help">Skills, MCPs e regras do ${esc(KIND[a.kind])} ainda não aparecem aqui. Por enquanto, eles ficam em <code>${
            a.kind === "gemini" ? "~/.gemini/settings.json" : "~/.codex/config.toml"
          }</code>.</p></section>`
        : ""
    }`;
  body.querySelectorAll<HTMLButtonElement>(".theme-card").forEach((b) => (b.onclick = () => setTheme(b.dataset.t!)));
  bindModels(body, o.model, async (model) => {
    await saveOpts({ model });
    if (current && !current.id) current.model = options[current.ai.id].model;
    renderAll();
  });
  body.querySelectorAll<HTMLButtonElement>("#def-mode .mode-card").forEach(
    (b) =>
      (b.onclick = async () => {
        const t = { mode: opts().mode };
        if (!(await setMode(b.dataset.mode!, t))) return;
        await saveOpts({ mode: t.mode });
        if (current && !current.id) current.mode = t.mode;
        renderAll();
      }),
  );
  const def = body.querySelector<HTMLElement>("#def-effort");
  if (def) bindEffort(def, (e) => saveDefaultEffort(e).then(() => renderThread()));
  const sys = body.querySelector<HTMLTextAreaElement>("#opt-system");
  if (sys) {
    sys.value = o.system;
    body.querySelector<HTMLButtonElement>("#save-system")!.onclick = async (e) => {
      const st = (e.currentTarget as HTMLElement).nextElementSibling;
      try {
        await saveOpts({ system: sys.value });
        status(st, "Salvo. Vale a partir da próxima mensagem.", "ok");
      } catch (err) {
        status(st, String(err), "err");
      }
    };
  }
}

async function tabModelo(body: HTMLElement) {
  const a = current!.ai;
  const o = opts();
  body.innerHTML = `<section class="s-card"><h3>${esc(a.label)}</h3><div class="facts" id="facts"><span class="muted">Lendo os detalhes do modelo…</span></div></section>
    <section class="s-card"><h3>Raciocínio (think)</h3>${
      effortLevels(a).length
        ? `<p class="p-help">Vale para as conversas novas com este modelo. Em cada conversa dá para trocar pelo botão ⌘.</p><div id="def-effort">${effortPicker(a, o.effort)}</div>`
        : `<p class="p-help">Este modelo não tem modo de raciocínio. Modelos como qwen3, deepseek-r1 e gpt-oss têm.</p>`
    }</section>
    <section class="s-card"><h3>Instrução de sistema</h3><p class="p-help">Vai no começo de toda conversa com este modelo, como uma regra de comportamento.</p>
      <textarea class="s-text" id="opt-system" rows="4" placeholder="Ex.: Você é um assistente que responde em português, em poucas linhas."></textarea>
      <div class="s-row"><button type="button" class="btn-sm primary" id="save-system">Salvar</button><span class="s-status"></span></div></section>
    <section class="s-card"><h3>Criatividade (temperatura)</h3><p class="p-help">Mais baixo: respostas mais previsíveis. Mais alto: mais variadas.</p>
      <div class="s-row"><input type="range" id="opt-temp" min="0" max="2" step="0.1" aria-label="Temperatura"><output id="temp-out"></output>
      <button type="button" class="btn-sm" id="temp-reset">Usar o padrão do modelo</button></div></section>
    <section class="s-card"><h3>Memória da conversa (contexto)</h3><p class="p-help">Quanto texto o modelo consegue considerar de uma vez. Mais contexto usa mais memória RAM.</p>
      <select class="s-select" id="opt-ctx" aria-label="Tamanho do contexto"></select><span class="s-status" id="ctx-status"></span></section>
    <section class="s-card"><h3>Avançado</h3><p class="p-help">Em branco usa o padrão do modelo. Valem a partir da próxima mensagem.</p>
      <div class="adv">
        <label class="adv-field"><span class="p-name">Tamanho máximo da resposta</span><span class="p-desc">Em tokens. Corta respostas longas demais.</span>
          <select class="s-select" data-opt="num_predict"><option value="">Padrão do modelo</option>${[256, 512, 1024, 2048, 4096, 8192]
            .map((n) => `<option value="${n}">${n.toLocaleString("pt-BR")} tokens</option>`)
            .join("")}<option value="-1">Sem limite</option></select></label>
        <label class="adv-field"><span class="p-name">Manter na memória</span><span class="p-desc">Tempo que o modelo fica carregado depois de responder. Descarregar libera RAM; manter faz a próxima resposta começar mais rápido.</span>
          <select class="s-select" data-opt="keep_alive"><option value="">Padrão (5 minutos)</option><option value="0">Descarregar logo depois de responder</option><option value="30m">30 minutos</option><option value="1h">1 hora</option><option value="-1">Sempre carregado</option></select></label>
        <label class="adv-field"><span class="p-name">Semente (seed)</span><span class="p-desc">Com o mesmo número, a mesma pergunta tende a gerar a mesma resposta.</span>
          <input class="s-input" type="number" step="1" data-opt="seed" placeholder="Aleatória"></label>
        <label class="adv-field"><span class="p-name">Top K</span><span class="p-desc">Quantas palavras candidatas o modelo considera a cada passo. Menos deixa mais focado.</span>
          <input class="s-input" type="number" min="1" max="1000" step="1" data-opt="top_k" placeholder="Padrão do modelo"></label>
        <label class="adv-field"><span class="p-name">Top P</span><span class="p-desc">De 0 a 1. Limita as candidatas pela soma das chances. Menos deixa mais focado.</span>
          <input class="s-input" type="number" min="0" max="1" step="0.05" data-opt="top_p" placeholder="Padrão do modelo"></label>
        <label class="adv-field"><span class="p-name">Min P</span><span class="p-desc">De 0 a 1. Descarta candidatas muito improváveis.</span>
          <input class="s-input" type="number" min="0" max="1" step="0.01" data-opt="min_p" placeholder="Padrão do modelo"></label>
        <label class="adv-field"><span class="p-name">Penalidade de repetição</span><span class="p-desc">Acima de 1 evita que o modelo repita frases.</span>
          <input class="s-input" type="number" min="0" max="3" step="0.05" data-opt="repeat_penalty" placeholder="Padrão do modelo"></label>
        <div class="adv-field"><span class="p-name">Responder em JSON</span><span class="p-desc">Força a resposta a ser um JSON válido. Útil para usar o resultado em scripts.</span>
          <button type="button" class="switch" role="switch" id="opt-json" aria-checked="${o.json}" aria-label="Responder em JSON"><i></i></button></div>
      </div>
      <div class="s-row"><button type="button" class="btn-sm" id="adv-reset">Restaurar padrões</button><span class="s-status" id="adv-status"></span></div></section>`;
  const advStatus = body.querySelector("#adv-status");
  body.querySelectorAll<HTMLInputElement | HTMLSelectElement>("[data-opt]").forEach((el) => {
    const key = el.dataset.opt as keyof AiOptions;
    const cur = o[key];
    el.value = cur == null ? "" : String(cur);
    el.onchange = async () => {
      const raw = el.value.trim();
      const value = raw === "" ? null : key === "keep_alive" ? raw : Number(raw);
      try {
        const saved = await saveOpts({ [key]: value } as Partial<AiOptions>);
        const got = saved?.[key];
        el.value = got == null ? "" : String(got); // mostra o valor depois da validação
        status(advStatus, "Salvo.", "ok");
      } catch (err) {
        status(advStatus, String(err), "err");
      }
    };
  });
  const jsonSw = body.querySelector<HTMLButtonElement>("#opt-json")!;
  jsonSw.onclick = async () => {
    const on = jsonSw.getAttribute("aria-checked") !== "true";
    await saveOpts({ json: on });
    jsonSw.setAttribute("aria-checked", String(on));
    status(advStatus, "Salvo.", "ok");
  };
  body.querySelector<HTMLButtonElement>("#adv-reset")!.onclick = async () => {
    await saveOpts({ num_predict: null, seed: null, top_k: null, top_p: null, min_p: null, repeat_penalty: null, keep_alive: null, json: false });
    renderThread();
  };
  const def = body.querySelector<HTMLElement>("#def-effort");
  if (def) bindEffort(def, (e) => saveDefaultEffort(e).then(() => renderThread()));
  const sys = body.querySelector<HTMLTextAreaElement>("#opt-system")!;
  sys.value = o.system;
  body.querySelector<HTMLButtonElement>("#save-system")!.onclick = async (e) => {
    const st = (e.currentTarget as HTMLElement).nextElementSibling;
    await saveOpts({ system: sys.value }).then(() => status(st, "Salvo. Vale a partir da próxima mensagem.", "ok"), (err) => status(st, String(err), "err"));
  };
  const temp = body.querySelector<HTMLInputElement>("#opt-temp")!;
  const out = body.querySelector<HTMLOutputElement>("#temp-out")!;
  const showTemp = (t: number | null) => {
    temp.value = String(t ?? 0.8);
    out.textContent = t == null ? "padrão do modelo" : t.toFixed(1);
  };
  showTemp(o.temperature);
  temp.oninput = () => (out.textContent = Number(temp.value).toFixed(1));
  temp.onchange = () => saveOpts({ temperature: Number(temp.value) });
  body.querySelector<HTMLButtonElement>("#temp-reset")!.onclick = () => saveOpts({ temperature: null }).then(() => showTemp(null));

  const info = await invoke<OllamaInfo>("ollama_info", { model: a.model });
  if (settingsTab !== "modelo" || current?.ai.id !== a.id) return;
  const gb = (n: number) => `${(n / 1e9).toFixed(1).replace(".", ",")} GB`;
  const facts: [string, string][] = [
    ["Família", info.family],
    ["Parâmetros", info.parameters],
    ["Quantização", info.quantization],
    ["Tamanho no disco", info.size ? gb(info.size) : ""],
    ["Contexto máximo", info.context ? info.context.toLocaleString("pt-BR") : ""],
    ["Capacidades", info.capabilities.map((c) => ({ completion: "texto", vision: "imagens", tools: "ferramentas", thinking: "raciocínio", embedding: "embeddings" })[c] ?? c).join(", ")],
  ];
  body.querySelector("#facts")!.innerHTML = facts
    .filter(([, v]) => v)
    .map(([k, v]) => `<div><span>${k}</span><strong>${esc(v)}</strong></div>`)
    .join("");
  const ctx = body.querySelector<HTMLSelectElement>("#opt-ctx")!;
  const sizes = [2048, 4096, 8192, 16384, 32768, 65536, 131072].filter((n) => !info.context || n <= info.context);
  ctx.innerHTML = `<option value="">Padrão do modelo</option>${sizes.map((n) => `<option value="${n}">${n.toLocaleString("pt-BR")} tokens</option>`).join("")}`;
  ctx.value = o.num_ctx ? String(o.num_ctx) : "";
  ctx.onchange = () =>
    saveOpts({ num_ctx: ctx.value ? Number(ctx.value) : null }).then(
      () => status(body.querySelector("#ctx-status"), "Salvo.", "ok"),
      (err) => status(body.querySelector("#ctx-status"), String(err), "err"),
    );
}

function needInfo(body: HTMLElement): boolean {
  if (claudeInfo) return true;
  body.innerHTML = `<section class="s-card"><p class="p-help">Lendo a configuração do Claude Code…</p></section>`;
  return false;
}

function chips(list: string[], max = 10) {
  const shown = list.slice(0, max).map((n) => `<span class="chip">${esc(n)}</span>`).join("");
  return shown + (list.length > max ? `<span class="chip more">+${list.length - max}</span>` : "");
}

function tabSkills(body: HTMLElement) {
  if (editing) return skillEditor(body);
  if (!needInfo(body)) return;
  const info = claudeInfo!;
  const mine = new Set(info.user_skills.map((s) => s.name));
  const builtin = info.commands.filter((c) => c.skill && !c.name.includes(":") && !mine.has(c.name)).map((c) => c.name);
  const pluginsTab = settingsTab === "plugins";
  body.innerHTML = `<div class="s-toolbar"><input type="search" class="s-input" id="skill-q" placeholder="${pluginsTab ? "Procurar plugin…" : "Procurar skill…"}" aria-label="Procurar">
      ${pluginsTab ? "" : `<button type="button" class="btn-sm primary" id="new-skill">Nova skill</button>`}</div>
${pluginsTab ? `
    <section class="s-card"><h3>Instalar plugin</h3><p class="p-help">Plugins trazem skills, comandos e MCPs prontos. Eles vêm de lojas: adicione a loja uma vez e depois instale os plugins dela.</p>
      <div class="s-form">
        <label class="s-label" for="mk-src">Loja</label><div class="s-inline"><input class="s-input" id="mk-src" placeholder="dono/repositório do GitHub, URL ou pasta" autocomplete="off" spellcheck="false"><button type="button" class="btn-sm" id="mk-add">Adicionar loja</button></div>
        <label class="s-label" for="pl-id">Plugin</label><div class="s-inline"><input class="s-input" id="pl-id" placeholder="nome@loja" autocomplete="off" spellcheck="false"><button type="button" class="btn-sm primary" id="pl-install">Instalar</button></div>
      </div><div class="s-row"><span class="s-status" id="pl-status"></span></div></section>
    <section class="s-card"><h3>Plugins <span class="count">${info.plugins.length}</span></h3>
      <p class="p-help">Desativar um plugin tira as skills, comandos e MCPs dele, no terminal e aqui.</p>
      <div class="s-list">${info.plugins
        .map(
          (p) => `<div class="s-item" data-q="${esc((p.name + " " + p.skills.join(" ")).toLowerCase())}"><div class="s-main"><span class="p-name">${esc(p.name)} <span class="faint">${esc(p.id.split("@")[1] ?? "")}</span></span>
            <span class="chips">${p.enabled ? chips(p.skills) || `<span class="p-desc">Sem skills</span>` : `<span class="p-desc">Desativado</span>`}</span></div>
            <div class="s-actions"><span class="s-status"></span><button type="button" class="switch" role="switch" aria-checked="${p.enabled}" aria-label="${p.enabled ? "Desativar" : "Ativar"} ${esc(p.name)}" data-plugin="${esc(p.id)}"><i></i></button></div></div>`,
        )
        .join("")}</div></section>
` : `
    <section class="s-card"><h3>Suas skills <span class="count">${info.user_skills.length}</span></h3>
      <p class="p-help">Ficam em <code>~/.claude/skills</code> e valem no terminal e aqui. O Orbia guarda uma cópia .bak antes de salvar.</p>
      <div class="s-list">${
        info.user_skills
          .map(
            (s) => `<div class="s-item" data-q="${esc((s.name + " " + s.description).toLowerCase())}"><div class="s-main"><span class="p-name">/${esc(s.name)}</span><span class="p-desc">${esc(s.description)}</span></div>
            <div class="s-actions"><button type="button" class="btn-sm" data-edit="${esc(s.name)}">Editar</button><button type="button" class="btn-sm danger" data-del="${esc(s.name)}">Apagar</button></div></div>`,
          )
          .join("") || `<p class="p-help">Nenhuma ainda.</p>`
      }</div></section>
    ${
      builtin.length
        ? `<section class="s-card"><h3>Do Claude Code <span class="count">${builtin.length}</span></h3><p class="p-help">Vêm com o próprio Claude Code e não dá para editar.</p><div class="chips">${chips(builtin, 60)}</div></section>`
        : ""
    }`}`;
  const plStatus = body.querySelector("#pl-status");
  const run = async (btn: HTMLButtonElement, busy: string, call: () => Promise<unknown>, done: string) => {
    btn.disabled = true;
    status(plStatus, busy);
    try {
      await call();
      status(plStatus, done, "ok");
      loadClaudeInfo();
    } catch (err) {
      status(plStatus, String(err), "err");
    }
    btn.disabled = false;
  };
  const mkAdd = body.querySelector<HTMLButtonElement>("#mk-add");
  if (mkAdd) mkAdd.onclick = (e) => {
    const source = body.querySelector<HTMLInputElement>("#mk-src")!.value;
    run(e.currentTarget as HTMLButtonElement, "Adicionando a loja…", () => invoke("marketplace_add", { source }), "Loja adicionada. Agora instale um plugin dela.");
  };
  const plInstall = body.querySelector<HTMLButtonElement>("#pl-install");
  if (plInstall) plInstall.onclick = (e) => {
    const id = body.querySelector<HTMLInputElement>("#pl-id")!.value;
    run(e.currentTarget as HTMLButtonElement, "Instalando…", () => invoke("plugin_install", { id }), "Plugin instalado. Recarregando a lista…");
  };
  const q = body.querySelector<HTMLInputElement>("#skill-q")!;
  q.oninput = () =>
    body.querySelectorAll<HTMLElement>(".s-item").forEach((el) => (el.hidden = !el.dataset.q!.includes(q.value.toLowerCase().trim())));
  const newSkill = body.querySelector<HTMLButtonElement>("#new-skill");
  if (newSkill) newSkill.onclick = () => {
    editing = { name: "", isNew: true, content: "---\nname: nome-da-skill\ndescription: Quando o Claude deve usar esta skill, em uma frase.\n---\n\n# Nome da skill\n\nO que o Claude deve fazer, passo a passo.\n" };
    renderThread();
  };
  body.querySelectorAll<HTMLButtonElement>("[data-edit]").forEach(
    (b) =>
      (b.onclick = async () => {
        const name = b.dataset.edit!;
        editing = { name, isNew: false, content: await invoke<string>("read_skill", { name }) };
        renderThread();
      }),
  );
  body.querySelectorAll<HTMLButtonElement>("[data-del]").forEach(
    (b) =>
      (b.onclick = async () => {
        const name = b.dataset.del!;
        if (!(await ask(`A pasta ~/.claude/skills/${name} e tudo o que está nela saem do seu computador. Ela some do terminal também. Não dá para desfazer.`, `Apagar a skill /${name}?`, "Apagar skill"))) return;
        try {
          await invoke("delete_skill", { name });
          claudeInfo!.user_skills = claudeInfo!.user_skills.filter((s) => s.name !== name);
          renderThread();
          loadClaudeInfo();
        } catch (err) {
          flash(String(err));
        }
      }),
  );
  body.querySelectorAll<HTMLButtonElement>("[data-plugin]").forEach(
    (b) =>
      (b.onclick = async () => {
        const enable = b.getAttribute("aria-checked") !== "true";
        const st = b.previousElementSibling;
        b.disabled = true;
        status(st, enable ? "Ativando…" : "Desativando…");
        try {
          await invoke("plugin_toggle", { id: b.dataset.plugin, enable });
          status(st, "Recarregando…");
          await loadClaudeInfo();
        } catch (err) {
          b.disabled = false;
          status(st, String(err), "err");
        }
      }),
  );
}

function tabLocalSkills(body: HTMLElement) {
  if (editing) return skillEditor(body);
  const on = new Set(opts().skills);
  const mine = new Set(localSkills.map((s) => s.name));
  const copy = claudeSkillsToCopy.filter((s) => !mine.has(s.name));
  body.innerHTML = `<div class="s-toolbar"><input type="search" class="s-input" id="skill-q" placeholder="Procurar skill…" aria-label="Procurar"><button type="button" class="btn-sm primary" id="new-skill">Nova skill</button></div>
    <section class="s-card"><h3>Skills do Orbia <span class="count">${localSkills.length}</span></h3>
      <p class="p-help">O Ollama não tem skills próprias, então o Orbia guarda as dele e entrega ao modelo. Digite <code>/nome</code> no começo da mensagem para usar uma skill naquela mensagem, ou deixe ela sempre ativa neste modelo. Valem para todos os modelos do Ollama.</p>
      <div class="s-list">${
        localSkills
          .map(
            (s) => `<div class="s-item" data-q="${esc((s.name + " " + s.description).toLowerCase())}"><div class="s-main"><span class="p-name">/${esc(s.name)}</span><span class="p-desc">${esc(s.description)}</span></div>
            <div class="s-actions"><label class="always"><span>Sempre ativa</span><button type="button" class="switch" role="switch" aria-checked="${on.has(s.name)}" aria-label="Sempre ativa em ${esc(current!.ai.label)}: ${esc(s.name)}" data-always="${esc(s.name)}"><i></i></button></label>
            <button type="button" class="btn-sm" data-edit="${esc(s.name)}">Editar</button><button type="button" class="btn-sm danger" data-del="${esc(s.name)}">Apagar</button></div></div>`,
          )
          .join("") || `<p class="p-help">Nenhuma ainda. Crie uma ou copie do Claude Code.</p>`
      }</div></section>
    ${
      copy.length
        ? `<section class="s-card"><h3>Copiar do Claude Code <span class="count">${copy.length}</span></h3><p class="p-help">Suas skills de <code>~/.claude/skills</code>. A cópia é independente: editar aqui não muda a do Claude. Skills que dependem de ferramentas do Claude (rodar comandos, abrir arquivos) não funcionam iguais num modelo local.</p>
      <div class="s-list">${copy
        .map(
          (s) => `<div class="s-item" data-q="${esc((s.name + " " + s.description).toLowerCase())}"><div class="s-main"><span class="p-name">/${esc(s.name)}</span><span class="p-desc">${esc(s.description)}</span></div>
          <div class="s-actions"><span class="s-status"></span><button type="button" class="btn-sm" data-copy="${esc(s.name)}">Copiar</button></div></div>`,
        )
        .join("")}</div></section>`
        : ""
    }`;
  const q = body.querySelector<HTMLInputElement>("#skill-q")!;
  q.oninput = () => body.querySelectorAll<HTMLElement>(".s-item").forEach((el) => (el.hidden = !el.dataset.q!.includes(q.value.toLowerCase().trim())));
  body.querySelector<HTMLButtonElement>("#new-skill")!.onclick = () => {
    editing = {
      name: "",
      isNew: true,
      local: true,
      content: "---\nname: nome-da-skill\ndescription: Para que serve, em uma frase.\n---\n\n# Nome da skill\n\nO que o modelo deve fazer, passo a passo.\n",
    };
    renderThread();
  };
  body.querySelectorAll<HTMLButtonElement>("[data-always]").forEach(
    (b) =>
      (b.onclick = async () => {
        const name = b.dataset.always!;
        const list = opts().skills.filter((n) => n !== name);
        if (b.getAttribute("aria-checked") !== "true") list.push(name);
        await saveOpts({ skills: list });
        renderThread();
      }),
  );
  body.querySelectorAll<HTMLButtonElement>("[data-edit]").forEach(
    (b) =>
      (b.onclick = async () => {
        const name = b.dataset.edit!;
        editing = { name, isNew: false, local: true, content: await invoke<string>("read_skill", { name, local: true }) };
        renderThread();
      }),
  );
  body.querySelectorAll<HTMLButtonElement>("[data-del]").forEach(
    (b) =>
      (b.onclick = async () => {
        const name = b.dataset.del!;
        if (!(await ask(`A skill /${name} sai do Orbia. As conversas que já usaram continuam com a cópia delas. Não dá para desfazer.`, `Apagar a skill /${name}?`, "Apagar skill"))) return;
        try {
          await invoke("delete_skill", { name, local: true });
          await loadLocalSkills();
          renderThread();
        } catch (err) {
          flash(String(err));
        }
      }),
  );
  body.querySelectorAll<HTMLButtonElement>("[data-copy]").forEach(
    (b) =>
      (b.onclick = async () => {
        b.disabled = true;
        try {
          await invoke("import_skill", { name: b.dataset.copy });
          await loadLocalSkills();
          renderThread();
        } catch (err) {
          b.disabled = false;
          status(b.previousElementSibling, String(err), "err");
        }
      }),
  );
}

function skillEditor(body: HTMLElement) {
  const e = editing!;
  body.innerHTML = `<section class="s-card editor"><h3>${e.isNew ? "Nova skill" : `Editar /${esc(e.name)}`}</h3>
    ${
      e.isNew
        ? `<label class="s-label" for="skill-name">Nome</label><input class="s-input" id="skill-name" placeholder="minha-skill" autocomplete="off" spellcheck="false">
           <p class="p-help">Letras minúsculas, números e hífen. Vira o comando /nome.</p>`
        : `<p class="p-help"><code>${e.local ? "Skills do Orbia" : "~/.claude/skills"}/${esc(e.name)}/SKILL.md</code></p>`
    }
    <textarea class="s-code" id="skill-body" rows="18" spellcheck="false" aria-label="Conteúdo da skill"></textarea>
    <div class="s-row"><button type="button" class="btn-sm" id="skill-cancel">Cancelar</button><button type="button" class="btn-sm primary" id="skill-save">Salvar</button><span class="s-status"></span></div></section>`;
  const ta = body.querySelector<HTMLTextAreaElement>("#skill-body")!;
  ta.value = e.content;
  const nameIn = body.querySelector<HTMLInputElement>("#skill-name");
  if (nameIn) {
    nameIn.oninput = () => {
      nameIn.value = nameIn.value.toLowerCase().replace(/\s+/g, "-");
      ta.value = ta.value.replace(/^name: .*$/m, `name: ${nameIn.value || "nome-da-skill"}`);
    };
    nameIn.focus();
  }
  body.querySelector<HTMLButtonElement>("#skill-cancel")!.onclick = () => {
    editing = null;
    renderThread();
  };
  body.querySelector<HTMLButtonElement>("#skill-save")!.onclick = async (ev) => {
    const st = (ev.currentTarget as HTMLElement).nextElementSibling;
    const name = nameIn ? nameIn.value.trim() : e.name;
    try {
      await invoke("save_skill", { name, content: ta.value, local: !!e.local });
      editing = null;
      if (e.local) {
        await loadLocalSkills();
        return renderThread();
      }
      if (claudeInfo && !claudeInfo.user_skills.some((s) => s.name === name)) claudeInfo.user_skills.push({ name, description: "" });
      renderThread();
      loadClaudeInfo();
    } catch (err) {
      status(st, String(err), "err");
    }
  };
}

const MCP_STATUS: Record<string, [string, string]> = {
  connected: ["Conectado", "ok"],
  "needs-auth": ["Precisa entrar", "warn"],
  failed: ["Falhou", "err"],
  pending: ["Conectando", "warn"],
  disabled: ["Desativado", ""],
};

function tabMcps(body: HTMLElement) {
  if (!needInfo(body)) return;
  const src = (m: { name: string; source: string }) =>
    m.source === "user" ? "Seu" : m.source === "plugin" ? `Plugin ${m.name.split(":")[1] ?? ""}` : m.source === "claudeai" ? "Conta claude.ai" : m.source === "project" ? "Projeto" : m.source;
  const label = (m: { name: string }) => m.name.replace(/^plugin:[^:]+:/, "").replace(/^claude\.ai /, "");
  body.innerHTML = `<section class="s-card"><h3>MCPs <span class="count">${claudeInfo!.mcps.length}</span></h3>
      <p class="p-help">Programas e serviços que o Claude pode usar. Os de plugins mudam junto com o plugin; os da conta claude.ai se configuram no site. “Precisa entrar” se resolve com <code>/mcp</code> no terminal do Claude Code.</p>
      <div class="s-list">${claudeInfo!.mcps
        .map((m) => {
          const [st, cls] = MCP_STATUS[m.status] ?? [m.status, ""];
          return `<div class="s-item"><div class="s-main"><span class="p-name">${esc(label(m))}</span><span class="p-desc">${esc(src(m))}</span></div>
            <div class="s-actions"><span class="badge ${cls}"><i></i>${st}</span>${
              m.source === "user" ? `<button type="button" class="btn-sm danger" data-rm="${esc(m.name)}">Remover</button>` : ""
            }</div></div>`;
        })
        .join("")}</div></section>
    <section class="s-card"><h3>Adicionar MCP</h3><p class="p-help">Fica disponível em todas as conversas com o Claude, no terminal e aqui.</p>
      <div class="s-form">
        <label class="s-label" for="mcp-name">Nome</label><input class="s-input" id="mcp-name" placeholder="github" autocomplete="off" spellcheck="false">
        <span class="s-label">Tipo</span><div class="seg" role="radiogroup" aria-label="Tipo de MCP">
          <button type="button" role="radio" data-kind="stdio" aria-checked="true">Programa no PC</button><button type="button" role="radio" data-kind="http" aria-checked="false">Endereço na internet</button></div>
        <label class="s-label" for="mcp-target" id="mcp-target-label">Comando</label><input class="s-input" id="mcp-target" placeholder="npx" autocomplete="off" spellcheck="false">
        <label class="s-label" for="mcp-args" id="mcp-args-label">Argumentos</label><input class="s-input" id="mcp-args" placeholder="-y @modelcontextprotocol/server-filesystem /home/voce/Documentos" autocomplete="off" spellcheck="false">
      </div>
      <div class="s-row"><button type="button" class="btn-sm primary" id="mcp-add">Adicionar</button><span class="s-status"></span></div></section>`;
  let http = false;
  const seg = body.querySelectorAll<HTMLButtonElement>(".seg button");
  seg.forEach(
    (b) =>
      (b.onclick = () => {
        http = b.dataset.kind === "http";
        seg.forEach((x) => x.setAttribute("aria-checked", String(x === b)));
        $("mcp-target-label").textContent = http ? "Endereço" : "Comando";
        body.querySelector<HTMLInputElement>("#mcp-target")!.placeholder = http ? "https://exemplo.com/mcp" : "npx";
        $("mcp-args-label").hidden = http;
        body.querySelector<HTMLInputElement>("#mcp-args")!.hidden = http;
      }),
  );
  body.querySelector<HTMLButtonElement>("#mcp-add")!.onclick = async (ev) => {
    const btn = ev.currentTarget as HTMLButtonElement;
    const st = btn.nextElementSibling;
    const val = (id: string) => body.querySelector<HTMLInputElement>(id)!.value.trim();
    const args = [...val("#mcp-args").matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
    btn.disabled = true;
    status(st, "Adicionando…");
    try {
      await invoke("mcp_add", { name: val("#mcp-name"), http, target: val("#mcp-target"), args: http ? [] : args });
      status(st, "Adicionado. Recarregando a lista…", "ok");
      await loadClaudeInfo();
    } catch (err) {
      btn.disabled = false;
      status(st, String(err), "err");
    }
  };
  body.querySelectorAll<HTMLButtonElement>("[data-rm]").forEach(
    (b) =>
      (b.onclick = async () => {
        const name = b.dataset.rm!;
        if (!(await ask(`O Claude deixa de usar o MCP “${name}”, no terminal e aqui. Para voltar, é preciso adicionar de novo.`, `Remover o MCP ${name}?`, "Remover MCP"))) return;
        b.disabled = true;
        try {
          await invoke("mcp_remove", { name });
          await loadClaudeInfo();
        } catch (err) {
          b.disabled = false;
          flash(String(err));
        }
      }),
  );
}

async function tabRegras(body: HTMLElement) {
  body.innerHTML = `<section class="s-card"><h3>Regras do Claude</h3><p class="p-help" id="rules-path">Lendo…</p>
    <textarea class="s-code" id="rules" rows="18" spellcheck="false" aria-label="Regras" placeholder="Ex.: Sempre responda em português. Prefira exemplos curtos."></textarea>
    <div class="s-row"><button type="button" class="btn-sm primary" id="rules-save">Salvar</button><span class="s-status"></span></div></section>`;
  const r = await invoke<{ path: string; content: string }>("claude_rules");
  const path = body.querySelector("#rules-path");
  if (!path) return;
  path.innerHTML = `Instruções que o Claude Code segue em todas as conversas, no terminal e aqui. Ficam em <code>${esc(r.path)}</code>. O Orbia guarda uma cópia .bak antes de salvar.`;
  const ta = body.querySelector<HTMLTextAreaElement>("#rules")!;
  ta.value = r.content;
  body.querySelector<HTMLButtonElement>("#rules-save")!.onclick = async (ev) => {
    const st = (ev.currentTarget as HTMLElement).nextElementSibling;
    await invoke("save_claude_rules", { content: ta.value }).then(
      () => status(st, "Salvo. Vale a partir da próxima mensagem.", "ok"),
      (err) => status(st, String(err), "err"),
    );
  };
}

// ---------- uso do plano do Claude (rodapé da barra lateral) ----------

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/// "Nov 25, 5:59pm" ou "6pm" (horário local) → Date.
function resetDate(text: string): Date | null {
  const m = text.match(/^(?:([A-Za-z]{3})\w*\.? (\d{1,2}),? )?(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/i);
  if (!m) return null;
  const now = new Date();
  let h = Number(m[3]) % 12;
  if (m[5].toLowerCase() === "pm") h += 12;
  const month = m[1] ? MONTHS.indexOf(m[1].toLowerCase()) : now.getMonth();
  const d = new Date(now.getFullYear(), month, m[2] ? Number(m[2]) : now.getDate(), h, Number(m[4] ?? 0));
  if (!m[1] && d < now) d.setDate(d.getDate() + 1);
  if (d.getTime() < now.getTime() - 864e5) d.setFullYear(d.getFullYear() + 1);
  return d;
}

function left(d: Date | null): string {
  if (!d) return "";
  const min = Math.round((d.getTime() - Date.now()) / 60000);
  if (min <= 0) return ""; // já zerou; a próxima atualização traz o novo horário
  if (min >= 1440) return `${Math.floor(min / 1440)}d ${Math.floor((min % 1440) / 60)}h`;
  if (min >= 60) return `${Math.floor(min / 60)}h ${min % 60}m`;
  return `${min}m`;
}

function renderUsage() {
  const el = $("usage");
  const rows = usage.slice(0, 2);
  el.hidden = !rows.length;
  if (!rows.length) return;
  const name = (u: Usage) => (/session/i.test(u.label) ? "sessão" : /week/i.test(u.label) ? "semana" : u.label);
  const tip = rows
    .map((u) => {
      const d = resetDate(u.resets);
      return `${name(u)[0].toUpperCase() + name(u).slice(1)}: ${u.percent}% usado${d ? `, zera ${d.toLocaleString("pt-BR", { weekday: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}` : ""}`;
    })
    .join("\n");
  const main = rows[0];
  el.title = `Uso do seu plano do Claude\n${tip}`;
  el.innerHTML = `<span class="u-icon">${kindIcon.claude}</span>
    <span class="u-bar" role="meter" aria-label="Uso da ${name(main)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${main.percent}"><i style="width:${Math.min(100, main.percent)}%" class="${main.percent >= 90 ? "hot" : ""}"></i></span>
    <span class="u-text">${rows.map((u) => `<span><b>${u.percent}%</b> ${left(resetDate(u.resets))}</span>`).join('<span class="u-sep">·</span>')}</span>
    <button type="button" class="icon-btn small" id="usage-refresh" aria-label="Atualizar o uso" title="Atualizar">${icon.refresh(13)}</button>`;
  $("usage-refresh").onclick = loadUsage;
}

async function loadUsage() {
  if (!ais.some((a) => a.kind === "claude")) return;
  $("usage").classList.add("loading");
  const u = await invoke<Usage[]>("claude_usage");
  $("usage").classList.remove("loading");
  if (u.length) usage = u;
  renderUsage();
}
setInterval(loadUsage, 10 * 60 * 1000);
setInterval(renderUsage, 60 * 1000); // o tempo que falta anda sozinho

// ---------- painel de comandos (ao lado do clipe) ----------

function renderPanel() {
  if (!current) return;
  const a = current.ai;
  const claude = a.kind === "claude";
  const conversa = claude ? (slashCmds ?? []).filter((c) => !c.skill && !c.name.includes(":")) : [];
  const plugins = claude ? (slashCmds ?? []).filter((c) => !c.skill && c.name.includes(":")) : [];
  const cmdRow = (c: SlashCmd) =>
    `<button type="button" class="p-cmd" data-cmd="${esc(c.name)}"><span class="p-name">/${esc(c.name)}</span><span class="p-desc">${esc(c.description)}</span></button>`;
  els.panel.innerHTML = `
    ${
      claude
        ? `<section><h3>Modelo</h3><p class="p-help">Vale para as próximas mensagens desta conversa.</p>
      ${modelPicker(current.model ?? null)}</section>`
        : ""
    }
    ${claude ? `<section><h3>Modo</h3><p class="p-help">Quanto o Claude pode fazer sem perguntar. Shift+Tab na caixa de mensagem troca.</p><div class="modes">${modeCards(current.mode)}</div></section>` : ""}
    ${effortLevels(a).length ? `<section><h3>${a.kind === "ollama" ? "Raciocínio" : "Esforço"}</h3>${effortPicker(a, current.effort, current.model)}</section>` : ""}
    ${conversa.length ? `<section><h3>Conversa</h3><p class="p-help">Um clique roda o comando nesta conversa.</p>${conversa.map(cmdRow).join("")}</section>` : ""}
    ${plugins.length ? `<section><h3>Comandos de plugins</h3>${plugins.map(cmdRow).join("")}</section>` : ""}
    ${
      claude
        ? `<section><h3>Plugins e MCPs</h3><div class="p-links">
        <button type="button" class="btn-sm" data-open="plugins">Instalar e gerenciar plugins</button>
        <button type="button" class="btn-sm" data-open="mcps">Gerenciar MCPs</button></div></section>`
        : ""
    }`;
  bindModels(els.panel, current.model ?? null, (m) => {
    current!.model = m;
    renderTop();
    renderPanel();
  });
  els.panel.querySelectorAll<HTMLButtonElement>(".mode-card").forEach((b) => (b.onclick = () => setMode(b.dataset.mode!)));
  bindEffort(els.panel, (e) => {
    current!.effort = e;
    renderTop();
    renderPanel();
  });
  els.panel.querySelectorAll<HTMLButtonElement>(".p-cmd").forEach(
    (b) =>
      (b.onclick = () => {
        if (current?.busy) return flash("Espere a resposta terminar para rodar outro comando");
        closePanel();
        els.input.value = `/${b.dataset.cmd}`;
        send();
      }),
  );
  els.panel.querySelectorAll<HTMLButtonElement>("[data-open]").forEach(
    (b) =>
      (b.onclick = () => {
        settingsTab = b.dataset.open!;
        editing = null;
        renderAll();
      }),
  );
}

function openPanel() {
  closeSlash();
  renderPanel();
  els.panel.hidden = false;
  els.cmds.setAttribute("aria-expanded", "true");
  els.cmds.classList.add("on");
}

function closePanel() {
  els.panel.hidden = true;
  els.cmds.setAttribute("aria-expanded", "false");
  els.cmds.classList.remove("on");
}

els.cmds.onclick = () => (els.panel.hidden ? openPanel() : closePanel());
document.addEventListener("mousedown", (e) => {
  const t = e.target as HTMLElement;
  if (!els.panel.hidden && !els.panel.contains(t) && !els.cmds.contains(t)) closePanel();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !els.panel.hidden) {
    closePanel();
    els.cmds.focus();
  }
});

// ---------- composer ----------

function autosize() {
  els.input.style.height = "auto";
  els.input.style.height = Math.min(els.input.scrollHeight, 220) + "px";
}
els.input.addEventListener("input", () => {
  autosize();
  updateComposer();
  slashActive = 0;
  updateSlash();
});
els.input.addEventListener("keydown", (e) => {
  if (!els.slash.hidden) {
    const n = slashItems.length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (n) slashActive = (slashActive + (e.key === "ArrowDown" ? 1 : n - 1)) % n;
      return updateSlash();
    }
    if ((e.key === "Enter" || e.key === "Tab") && n && !e.shiftKey) {
      e.preventDefault();
      // Comando do Orbia já digitado inteiro: roda direto, como no terminal.
      if (e.key === "Enter" && !current?.busy && LOCAL_CMDS.some((c) => els.input.value === `/${c.name}`)) return void send();
      return pickSlash(slashActive);
    }
    if (e.key === "Escape") {
      e.preventDefault();
      return closeSlash();
    }
  }
  if (e.key === "Tab" && e.shiftKey && current?.ai.kind === "claude") {
    e.preventDefault();
    return cycleMode();
  }
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    if (!current?.busy) send();
  }
});
els.composer.onsubmit = (e) => {
  e.preventDefault();
  send();
};
els.newBtn.onclick = () => {
  current = null;
  settingsTab = null;
  pending = [];
  renderAll();
};
$("rescan").onclick = rescan;

// Copiar código e comandos; links abrem no navegador, nunca dentro do app.
document.addEventListener("click", async (e) => {
  const target = e.target as HTMLElement;
  const copy = target.closest<HTMLButtonElement>(".copy");
  if (copy) {
    const text = copy.closest(".code")?.querySelector("pre")?.textContent ?? copy.closest(".cmd")?.querySelector("code")?.textContent ?? "";
    await navigator.clipboard.writeText(text);
    const plain = copy.classList.contains("plain");
    copy.innerHTML = plain ? "Copiado" : `${icon.check}<span>Copiado</span>`;
    setTimeout(() => (copy.innerHTML = plain ? "Copiar" : `${icon.copy}<span>Copiar</span>`), 1600);
    return;
  }
  const a = target.closest<HTMLAnchorElement>("a[href]");
  if (a) {
    e.preventDefault();
    if (/^https?:\/\//i.test(a.href)) openUrl(a.href);
  }
});

$("gear").innerHTML = icon.gear;
$("gear").onclick = () => (settingsTab ? closeSettings() : openSettings());
invoke<Record<string, AiOptions>>("get_options").then((o) => (options = o));

renderAll();
loadSummaries();
rescan();
