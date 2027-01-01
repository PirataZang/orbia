# Changelog

Todas as mudanças notáveis deste projeto ficam neste arquivo.

O formato segue o [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/)
e o projeto usa [Versionamento Semântico](https://semver.org/lang/pt-BR/).

<!--
INSTRUÇÕES PARA IA (Claude, Copilot, Cursor, ChatGPT…) — leia antes de editar.

Este arquivo é lido pelo DevScope (módulo Releases) na hora de lançar:
  - a seção "## [X.Y.Z] - AAAA-MM-DD" da versão vira a MENSAGEM DA TAG e as
    notas da Release no GitHub — escreva para quem vai ler a página da release;
  - se existe seção para a próxima patch, minor ou major, essa é a versão que
    o DevScope sugere. Então a versão escolhida aqui é a que vai ser lançada.

Como escrever:
  1. Levante o que mudou desde a última release, sem inventar nada:
       git log $(git describe --tags --abbrev=0)..HEAD --oneline
     e o diff quando a mensagem do commit não disser o efeito.
  2. Novidades entram em "## [Unreleased]". Na hora de lançar, renomeie para
     "## [X.Y.Z] - AAAA-MM-DD" e deixe um "## [Unreleased]" vazio acima dela.
  3. Agrupe em ### Added, ### Changed, ### Deprecated, ### Removed, ### Fixed e
     ### Security — nesta ordem, só os que tiverem item.
  4. Um item por mudança que o USUÁRIO percebe, não um por commit. Comece pelo
     efeito ("Login lembra o último e-mail"), não pela implementação
     ("refatora AuthService"). Nome da funcionalidade em negrito.
  5. Escolha a versão pelo maior impacto: algo removido ou incompatível →
     major; funcionalidade nova → minor; só correção ou ajuste pequeno → patch.
  6. Escreva no idioma deste arquivo. Não apague nem reescreva versões já
     lançadas.
-->

## [Unreleased]

### Added

- **Mais modelos do Claude:** o Fable entrou nos cartões de modelo, e uma lista traz as versões anteriores do Fable, Opus, Sonnet e Haiku. Dá para adicionar outro modelo pelo nome e remover depois. Vale no painel ⌘ e no modelo padrão das configurações.
- **Comandos no menu `/`:** além das skills, o menu lista os comandos do Claude Code e três do Orbia: `/model` e `/effort` trocam o modelo e o esforço da conversa (`/model opus 4.8`, `/effort high`), e `/clear` começa uma conversa nova.
- **Perguntas do Claude na conversa:** quando o Claude pergunta algo no meio da resposta, as opções aparecem num cartão para clicar, com campo para outra resposta e botão para pular. Com várias, elas aparecem uma por vez, em passos (1 de 4), e escolher a opção já leva à próxima. A pergunta e a resposta ficam salvas na conversa.
- **Qualquer arquivo no clipe:** PDF, Word (.docx), PowerPoint (.pptx), Excel (.xlsx, .xls), LibreOffice (.odt, .ods), texto, código e outros arquivos, também arrastando para a janela. O Orbia extrai o texto e manda junto da mensagem, então até o Ollama lê o conteúdo. Nas IAs de terminal o arquivo original também fica na pasta da conversa. Limite de 25 MB por arquivo.
- **Modos do Claude:** Executar (azul), Planejar (amarelo), Auto (ciano) e Pass (vermelho), no botão ao lado do ⌘, no painel ⌘ e com Shift+Tab, como no terminal. A caixa de mensagem fica com a cor do modo. No Planejar, o plano aparece num cartão para executar ou pedir ajuste; ao executar, o Claude passa para o Executar. O Pass pede confirmação antes de ligar. As configurações do Claude têm o modo padrão das conversas novas.
- **Skills para o Ollama:** as configurações de um modelo do Ollama têm a aba Skills, para criar, editar e apagar skills no mesmo formato das do Claude, ou copiar as suas de `~/.claude/skills`. Na conversa, `/nome` no começo da mensagem aplica a skill naquela mensagem, e o `/` lista as skills. Cada skill pode ficar sempre ativa num modelo, indo junto das instruções de sistema. A conversa guarda uma cópia da skill usada, então editar a skill depois não muda o histórico.
- **Aba Conta nas configurações:** mostra se o Claude, o Codex, o Gemini e o Ollama estão com login e com qual conta, e faz o login e o logout do Claude (assinatura ou Console), do Codex e do Ollama sem abrir o terminal. Quando a página de login mostra um código, dá para colar no Orbia.

### Fixed

- **Perguntas de segurança no Claude:** quando os filtros do modelo recusam a mensagem, a resposta vem do modelo reserva (do Opus 5.6 para o Opus 4.8, por exemplo) em vez de um erro. Um aviso na resposta mostra a troca, e a conversa continua no modelo novo. Antes, quem tinha o Claude Code configurado para perguntar antes de trocar recebia só o erro.
- **Conversa salva durante a resposta:** a sessão do Claude, o texto que já chegou e as perguntas com as respostas são gravados no meio do turno. Se o app fechar enquanto o Claude espera uma resposta, a conversa continua de onde parou, e o Claude lembra do que foi perguntado e respondido. Voltar a uma conversa que ainda está respondendo mostra a resposta ao vivo.
- **Esforço padrão:** com o esforço em "padrão", o seletor mostra o nível configurado no Claude Code (ou no Codex) em vez de deixar tudo desmarcado.
- **Colar imagem:** Ctrl+V com uma imagem copiada (print, imagem do navegador ou de outro app) anexa a imagem à mensagem, como nos outros chats. Antes ela só entrava em alguns casos.
- **Rolar durante a resposta:** dá para subir e ler a conversa enquanto a resposta chega. A tela só volta a acompanhar o texto quando você rola até o fim ou manda outra mensagem.

## [1.1.0] - 2026-11-25

### Added

- **Raciocínio na conversa:** com o Claude e com os modelos do Ollama que pensam, o raciocínio aparece recolhido acima da resposta. Ele fica salvo junto com a conversa, mesmo quando o modelo não chega a escrever a resposta.
- **Pensar antes de responder no Ollama:** um interruptor nas configurações do modelo liga ou desliga o `think`. No gpt-oss dá para escolher o nível (baixo, médio ou alto).
- **Opções avançadas do Ollama:** tamanho máximo da resposta, tempo que o modelo fica na memória (`keep_alive`), semente, top-k, top-p, min-p, penalidade de repetição e resposta em JSON. Valores fora do intervalo são recusados antes de chegar ao Ollama.
- **Imagem em tela cheia:** clicar numa imagem da conversa abre ela ocupando a tela. Outro clique mostra o tamanho real, com rolagem, e as setas ← → passam para as outras imagens da mensagem. Funciona também nas miniaturas anexadas antes de enviar.

### Fixed

- **Uso do plano do Claude:** depois do horário de reset, o rodapé deixa de mostrar "0m" para zerar.
- **Arquivos da release:** a release só é publicada quando o AppImage e o `.exe` saem os dois, e os nomes trazem a versão (`Orbia_1.0.0_amd64.AppImage`, `Orbia_1.0.0_x64.exe`). Na 1.0.0 o AppImage saiu com o nome `Orbia_0.1.0_amd64.AppImage`.

## [1.0.0] - 2026-11-25

Primeira versão.

### Added

- **Conversa com as IAs instaladas:** o Orbia acha o Ollama (um item por modelo baixado), o Claude Code, o Gemini CLI e o Codex e abre a conversa numa tela de chat. Se o Ollama estiver instalado mas parado, ele inicia o `ollama serve`. Os CLIs instalados pelo npm, nvm ou bun aparecem mesmo com o app aberto pelo menu.
- **Respostas formatadas:** Markdown, blocos de código com cores por linguagem e botão de copiar.
- **Imagens:** anexe pelo clipe, arrastando para a janela ou colando com Ctrl+V, nas IAs que aceitam imagem.
- **Quatro temas:** Roxo (padrão), Azul, Branco e Preto.
- **Configurações por IA:** a engrenagem abre as configurações da IA da conversa. No Claude: modelo e esforço padrão, instrução extra, skills, plugins, MCPs e as regras do `~/.claude/CLAUDE.md`, com cópia `.bak` antes de salvar. No Ollama: instrução de sistema, temperatura e tamanho do contexto. No Codex: esforço padrão.
- **Painel de comandos:** o botão ⌘ ao lado do clipe troca o modelo e o esforço (de low a max no Claude) da conversa e roda comandos como `/compact` e `/context` com um clique.
- **Menu `/`:** digitar `/` numa conversa com o Claude lista as suas skills, com a descrição de cada uma.
- **Uso do plano do Claude:** o rodapé da barra lateral mostra quanto da sessão e da semana já foi usado e quanto falta para zerar.
- **Histórico:** cada conversa fica salva num arquivo na pasta de dados do app, com o ícone da IA ao lado do título. Apagar pede confirmação.
- **Linux e Windows:** AppImage para Linux e `.exe` para Windows, sem instalador.
