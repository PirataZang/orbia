<p align="center">
  <img src="docs/assets/banner.png" alt="Orbia: converse com as IAs que já estão instaladas no seu computador" width="100%">
</p>

<p align="center">
  <a href="../../releases/latest"><img src="https://img.shields.io/badge/Linux-AppImage-a98bf5?style=flat-square&logo=linux&logoColor=white" alt="Linux: AppImage"></a>
  <a href="../../releases/latest"><img src="https://img.shields.io/badge/Windows-.exe-a98bf5?style=flat-square&logo=windows&logoColor=white" alt="Windows: .exe"></a>
  <img src="https://img.shields.io/badge/Tauri-2-2b2738?style=flat-square&logo=tauri&logoColor=white" alt="Tauri 2">
  <img src="https://img.shields.io/badge/Rust-backend-2b2738?style=flat-square&logo=rust&logoColor=white" alt="Backend em Rust">
  <img src="https://img.shields.io/badge/TypeScript-sem%20framework-2b2738?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript sem framework">
  <a href="LICENSE"><img src="https://img.shields.io/badge/licen%C3%A7a-MIT-2b2738?style=flat-square" alt="Licença MIT"></a>
</p>

Quem tem Ollama, Claude Code, Gemini CLI ou Codex instalado conversa com eles pelo terminal: texto cru, `**` e `#` aparecendo na tela, nada de imagem. O Orbia é um app de desktop que acha essas ferramentas sozinho e abre a conversa numa tela de chat, com Markdown formatado, blocos de código com botão de copiar, imagens e arquivos anexados (PDF, Word, Excel…).

Ele não pede chave de API, não pede conta e não se conecta a nenhum serviço por conta própria. Por baixo, roda os mesmos comandos que você rodaria no terminal.

<p align="center">
  <img src="docs/assets/conversa.png" alt="Conversa com o llama3.2-vision no tema Roxo: uma foto de praia anexada, a resposta em Markdown e um bloco de código bash" width="100%">
</p>

## O que ele acha no seu PC

Ao abrir, e toda vez que você clica no botão de procurar de novo, o Orbia procura:

| Ferramenta | O que precisa estar instalado | Aparece como | Imagens |
|---|---|---|---|
| **Ollama** | o Ollama, com pelo menos um modelo baixado | um item por modelo | nos modelos com visão (`llama3.2-vision`, `llava`…) |
| **Claude Code** | o comando `claude`, já logado | Claude | sim |
| **Gemini CLI** | o comando `gemini`, já logado | Gemini | sim |
| **Codex** | o comando `codex`, já logado | Codex | sim |

Se o Ollama estiver instalado mas parado, o Orbia inicia o `ollama serve` em segundo plano. Com o Claude, digitar `/` abre a lista dos comandos e das suas skills, com a descrição de cada um. `/model opus 4.8` troca o modelo da conversa, `/effort high` troca o esforço e `/clear` começa uma conversa nova. Quando o Claude faz uma pergunta no meio da resposta, as opções aparecem num cartão para clicar. Os CLIs instalados pelo npm, pelo nvm ou pelo bun aparecem mesmo quando o app é aberto pelo menu, que não lê o PATH do seu `.bashrc`.

<table>
  <tr>
    <td width="50%"><img src="docs/assets/inicio.png" alt="Primeira abertura: cartões com as quatro IAs encontradas e as etiquetas aceita imagens, local e sua conta"></td>
    <td width="50%"><img src="docs/assets/vazio.png" alt="Tela sem nenhuma IA: dois passos para instalar o Ollama e baixar um modelo, com os comandos para copiar"></td>
  </tr>
  <tr>
    <td align="center"><sub>Primeira abertura: escolha com quem conversar</sub></td>
    <td align="center"><sub>Nenhuma IA ainda: os comandos já vêm prontos para copiar</sub></td>
  </tr>
</table>

## Arquivos

O clipe, o arrastar e o colar aceitam imagens e arquivos de até 25 MB. De PDF, Word, PowerPoint, Excel, LibreOffice, texto e código, o Orbia extrai o texto e manda junto da mensagem, com as abas da planilha separadas. Assim qualquer IA lê o conteúdo, inclusive o Ollama. Nas IAs de terminal o original também fica na pasta da conversa, e o Claude pode abrir o PDF inteiro, com as imagens. Textos muito longos são cortados, com aviso.

## Quatro temas

Roxo é o padrão. Azul segue a mesma estrutura puxada para o azul, Branco é para usar de dia e Preto usa cinzas sem cor nenhuma. A troca fica na engrenagem do canto superior direito, aba Geral, e o app lembra a escolha.

<p align="center">
  <img src="docs/assets/temas.png" alt="A mesma conversa nos temas Roxo, Azul, Branco e Preto" width="100%">
</p>

## Configurações

A engrenagem abre as configurações da IA da conversa atual; ao trocar de IA na barra lateral, a tela troca junto.

- **Claude:** modelo padrão (Fable, Opus, Sonnet, Haiku, versões anteriores como o Opus 4.8 ou outro que você adicionar pelo nome), esforço padrão (de low a max), uma instrução extra só para as conversas no Orbia, suas skills (criar, editar, apagar), plugins (instalar, ativar e desativar), MCPs (ver o status, adicionar e remover) e as regras do `~/.claude/CLAUDE.md`. As mudanças valem também no terminal. Antes de salvar um arquivo, o Orbia guarda uma cópia `.bak`.
- **Ollama:** detalhes de cada modelo, pensar antes de responder (`think` ligado ou desligado; níveis no gpt-oss), instrução de sistema, temperatura, tamanho do contexto e opções avançadas (tamanho máximo da resposta, tempo na memória, semente, top-k, top-p, min-p, penalidade de repetição, resposta em JSON). Ficam guardados no Orbia. Com o pensar ligado, o raciocínio do modelo aparece recolhido acima da resposta.
- **Skills no Ollama:** o Ollama não tem skills próprias, então o Orbia guarda as dele, no mesmo formato `SKILL.md` do Claude. Crie na aba Skills ou copie as suas de `~/.claude/skills`. Na conversa, `/nome` no começo da mensagem aplica a skill; ligada em "Sempre ativa", ela vai nas instruções de todas as conversas com aquele modelo.
- **Codex:** esforço padrão.
- **Conta (todas):** se a IA está com login e com qual conta. Entrar e sair do Claude, do Codex e do Ollama (para os modelos na nuvem) usa os comandos oficiais de cada um, sem abrir o terminal. O Gemini só faz login dentro dele, então a aba mostra o comando.

Com o Claude, o botão de modo ao lado do ⌘ escolhe quanto ele pode fazer sem perguntar. Shift+Tab também troca, como no terminal:

| Modo | Cor | O que faz |
|---|---|---|
| Executar | azul | Cria e edita arquivos na pasta da conversa. É o padrão. |
| Planejar | amarelo | Só lê e monta um plano. O plano aparece num cartão com "Executar o plano" e "Continuar planejando". |
| Auto | ciano | Um verificador do Claude aprova sozinho as ações seguras. |
| Pass | vermelho | Faz tudo sem pedir permissão, inclusive rodar comandos no seu PC. Pede confirmação antes de ligar. |

Durante a conversa, o botão ⌘ ao lado do clipe troca o modelo e o esforço daquela conversa e roda comandos como `/compact` e `/context` com um clique. Quando os filtros de um modelo do Claude recusam uma mensagem, o que é comum em perguntas de segurança, o Claude Code repete o pedido no modelo reserva (o Opus 5.6 passa para o Opus 4.8) e a conversa continua nele. Isso vale no Orbia mesmo que o seu Claude Code esteja configurado para perguntar antes. Com o Claude, o rodapé da barra lateral mostra quanto do plano já foi usado na sessão e na semana, e quanto falta para zerar.

## Baixar e abrir

Pegue a versão mais nova na [página de releases](../../releases/latest).

**Linux.** Baixe o `.AppImage`, marque como executável (botão direito → Propriedades → Permitir executar como programa) e abra com dois cliques. Roda no Ubuntu 22.04 ou mais novo e em distribuições da mesma época.

**Windows 10 e 11.** Baixe o `orbia.exe` e abra. Na primeira vez o Windows mostra "O Windows protegeu o computador", porque o app não tem assinatura digital. Clique em **Mais informações** e depois em **Executar assim mesmo**.

Não tem instalador e não precisa de terminal.

## Seus arquivos e seus dados

- Cada conversa é um arquivo JSON na pasta de dados do app: `~/.local/share/app.orbia.desktop` no Linux, `%APPDATA%\app.orbia.desktop` no Windows. Ela só some quando você apaga.
- Os CLIs rodam numa pasta vazia, uma por conversa, dentro da pasta de dados. Nunca na sua pasta pessoal. As imagens e os arquivos anexados são copiados para lá.
- O Codex roda em sandbox somente leitura. O Gemini roda no modo padrão, que recusa as ações que pediriam aprovação. O Claude roda no modo escolhido (Executar, se você não mudar). Fora do Pass, o que pediria aprovação é recusado, e o Orbia só repassa as perguntas e o plano feitos a você.
- O Orbia só mexe na configuração das ferramentas quando você pede, pela tela de configurações (skills, plugins, MCPs, regras, login). Antes de salvar um arquivo, guarda uma cópia `.bak`.
- Com o Ollama, tudo fica no seu computador. Com Claude Code, Gemini CLI e Codex, a mensagem vai para a conta que você já usa no terminal, como iria se você digitasse lá.

## Como é feito

| Parte | Tecnologia |
|---|---|
| Janela | [Tauri 2](https://tauri.app), com o navegador que já vem no sistema (WebView2 no Windows, WebKitGTK no Linux) |
| Backend | Rust. Acha os binários, roda cada CLI com lista de argumentos (nunca por um shell) e repassa a saída linha a linha |
| Tela | TypeScript sem framework, Vite, [marked](https://marked.js.org) e [DOMPurify](https://github.com/cure53/DOMPurify) |
| Fontes | Sora na marca e nos títulos, Inter no texto, JetBrains Mono no código. Todas embutidas, nada carregado da internet |

Toda resposta passa pelo DOMPurify antes de virar HTML, e a CSP do app bloqueia scripts e imagens de fora. Uma resposta com `<script>` ou com uma imagem remota não executa nem carrega nada.

```
src/                 tela (main.ts, style.css)
src-tauri/src/
  tools.rs           varredura, execução dos CLIs e do Ollama, leitura do stream
  files.rs           arquivos anexados e extração de texto (PDF, Office, planilhas)
  auth.rs            aba Conta: status, login e logout
  settings.rs        skills, plugins, MCPs e regras do Claude Code
  lib.rs             comandos expostos à tela e conversas salvas em disco
.github/workflows/   build do AppImage e do .exe
docs/assets/         imagens deste README
```

## Desenvolver

Precisa de Rust, Node 20 ou mais novo e, no Linux, das bibliotecas do WebKitGTK:

```bash
sudo apt install libwebkit2gtk-4.1-dev build-essential libxdo-dev libssl-dev \
  libayatana-appindicator3-dev librsvg2-dev pkg-config
npm install
npm run tauri dev
```

Testes do backend:

```bash
cargo test --manifest-path src-tauri/Cargo.toml
```

## Gerar os instaladores

Publique uma tag de versão:

```bash
git tag v0.1.0 && git push --tags
```

O GitHub Actions monta o AppImage num runner Ubuntu 22.04 e o `.exe` num runner Windows, e anexa os dois à release. O AppImage é gerado no 22.04 porque só roda em sistemas com a glibc igual ou mais nova que a de onde foi montado.

Localmente, `npx tauri build --bundles appimage` gera um AppImage para teste em `src-tauri/target/release/bundle/appimage/`.

## Licença

[MIT](LICENSE). Pode usar, copiar, modificar e distribuir, inclusive em projetos comerciais, desde que mantenha o aviso de copyright.

<br>

<p align="center">
  <img src="docs/assets/icone.png" alt="" width="48"><br>
  <sub>As capturas deste README usam conversas de exemplo.</sub>
</p>
