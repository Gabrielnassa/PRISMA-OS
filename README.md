# PRISMA OS

**Sua agência no piloto automático. Você no controle.**

Central operacional de marketing com IA para agências que atendem vários clientes: perfil de marca estruturado, criação de posts e carrosséis com IA, peças realmente renderizadas e editáveis, controle de qualidade, aprovação vinculada à versão exata, exportação, histórico e custos — com isolamento de dados por cliente no backend **e** no banco.

> Estado atual: produção de conteúdo completa (marca, linha editorial, criação, aprovação pela equipe ou pelo cliente) e publicação nas redes pelas APIs oficiais (Instagram, Facebook, TikTok e YouTube), com e-mail, webhooks e agenda. As campanhas da Meta, do Google Ads e do TikTok Ads são lidas e avaliadas; na Meta, pausar, religar e mudar a verba passam pela aprovação da administração. A IA escreve variações de anúncio e cria imagem e vídeo de cada uma; publicar o anúncio na Meta continua manual. O SEO lê o Google Search Console, e as parcerias (UGC, influenciadores e imprensa) guardam a autorização de uso de cada conteúdo. Sites ainda não existem e não aparecem na interface. Veja [docs/STATUS.md](docs/STATUS.md).

## O que já funciona

| Fluxo | Onde |
| --- | --- |
| Login com sessões no banco, papéis e acesso por cliente | `/login`, Equipe |
| Cadastro de clientes e perfil de marca completo (negócio, público, voz, identidade visual, canais, ofertas confirmadas) | Clientes → Perfil da marca |
| Memória do cliente (fatos, preferências, hipóteses, sugestões) revisável e excluível | Clientes → Memória |
| Sugestão de cores da marca a partir do logotipo, de fotos ou de um print do perfil; pelo @ do Instagram com a API oficial da Meta (opcional, precisa de token) | Clientes → Perfil da marca |
| Exclusão definitiva de peças (uma a uma ou em lote) e de clientes (confirmação pelo nome), mantendo custos e auditoria | Conteúdos, Clientes → Visão geral |
| Mídia com validação do tipo real do arquivo | Clientes → Arquivos, Mídia |
| Pedido de conteúdo com briefing, sugestão de pautas e escolha de fotos | Criar |
| Skills da agência: criar, importar um SKILL.md (formato das skills do Claude) ou partir de um modelo; versões; executar para um cliente com o contexto da marca; histórico; resultado vira briefing de uma peça; baixar SKILL.md | Skills |
| Geração assíncrona (fila no PostgreSQL + worker) com direção de arte por regras e copy por IA | Conteúdos |
| 18 templates originais (6 famílias × 3) renderizados em SVG/PNG nas proporções 1:1, 4:5 e 9:16 | Layouts |
| Editor visual: textos com limite por campo ajustado ao layout, tema, alinhamento, escala, foto com foco/zoom, template, cores, fontes, logotipo | Conteúdos → editor |
| Controle de qualidade automático (texto cortado, contraste WCAG, marca, termos proibidos, CTA, números sem fonte, ofertas não confirmadas) | Painel de qualidade |
| Versões imutáveis, comparação e restauração | Conteúdos → Versões |
| Aprovação vinculada ao hash da versão; alteração exige nova aprovação; reprovação vira sugestão revisável na memória | Aprovações |
| Exportação PNG/ZIP (com legenda e textos alternativos) da versão aprovada; rascunhos identificados | Conteúdos → Exportar |
| Dashboard com dados reais e filtros por cliente, período, canal e status | Início |
| Auditoria de ações, custos por execução de IA (por modelo, inclusive fallback), tetos mensais por cliente | Atividade (opcional, ligada pelo servidor), Custos |
| Saúde do sistema e teste real de conexão com a IA | Integrações, `GET /api/health` |
| IA à escolha: Claude (Anthropic) ou ChatGPT (OpenAI), com custos por modelo nos dois | Integrações, `.env` |
| Pacote mensal por cliente com custo de IA estimado e linha editorial do mês (IA propõe, equipe aprova, peças criadas com as fotos do cliente) | Clientes → Linha editorial |
| Importação de fotos e vídeos da pasta do Google Drive de cada cliente | Clientes → Arquivos |
| O mês de cada cliente no painel (produzido × contratado, linha editorial, o que está parado esperando alguém) e calendário com as pautas de todos os clientes | Início, Calendário |
| Entrega do mês num ZIP (todas as peças aprovadas, uma pasta por peça com imagens e legenda), copiar legenda e duplicar peça | Início, Linha editorial, página da peça |
| Busca do Google por cliente: cliques, posição, respostas por IA e o que melhorar | SEO |
| Criadores UGC, influenciadores e imprensa, com autorização de uso, prazo e prova | Parcerias |
| Trava que não deixa publicar foto ou vídeo de pessoa sem autorização de uso em vigor | Mídia, Publicações |
| Números públicos dos concorrentes no Instagram e registro dos anúncios que a equipe viu | Concorrentes |
| Contratos, cobranças, despesas e margem de cada cliente, com aviso de vencimento | Financeiro |
| Proposta com contrato em PDF, aceita pelo cliente num link | Financeiro, Propostas |
| Aviso no sino e por e-mail quando algo para de funcionar | Automático |
| Guia de primeiros passos da agência | Início |
| Anúncio novo na Meta a partir de um criativo aprovado, sempre pausado | Criativos |
| Login em duas etapas com aplicativo autenticador | Configurações |
| Cópia de fotos e vídeos em outro serviço, com restauração | Integrações → Saúde do sistema |
| Primeiros passos de cada cliente (perfil, logotipo, fotos, pacote, linha editorial, IA) | Clientes → Visão geral |
| Chaves dos apps da Meta, TikTok e Google salvas criptografadas (ou na configuração do servidor) | Integrações |
| Contas de cada cliente conectadas pelo login oficial: Página do Facebook + Instagram profissional, TikTok, canal do YouTube | Clientes → Redes |
| Publicar ou agendar a versão aprovada no Instagram (post, carrossel, story), Facebook e TikTok, e vídeos da biblioteca no Reels, TikTok, YouTube e Facebook; nova tentativa automática; curtidas, comentários e alcance | Peça → Publicar, Publicações |
| Link para o cliente aprovar sem login (copiar, WhatsApp ou e-mail), com o nome de quem decidiu | Peça → Aprovação |
| E-mails para a equipe (pedido de aprovação, decisão, publicação com falha) pelo SMTP da agência | Integrações → E-mail |
| Webhooks assinados (HMAC) para n8n, Zapier e Make | Integrações → Webhooks |
| Agenda privada (ICS) com pautas e publicações para Google Agenda, Apple Calendário ou Outlook | Calendário |
| Link do mês: o cliente aprova ou pede ajuste em todas as peças pendentes num só link | Aprovações |
| Relatório do mês por cliente (entregas, publicações, alcance, curtidas, aprovações, anúncios, leads, busca no Google e parcerias), em PDF ou por link; no link, essas últimas partes só entram se você marcar | Cliente → Relatório do mês |
| Responsável e prazo por peça (prazo vem da data da pauta), "Minhas tarefas" e próximos 7 dias nas redes | Peça, Início |
| Avisos dentro do sistema (sino), busca rápida (Ctrl+K), atividade da equipe e prévia do feed do Instagram | Menu, Atividade, Cliente → Redes |
| Hospedagem na Hostinger sem VPS, com banco e arquivos no Supabase (`npm run hospedar` prepara tudo e copia os dados) | [docs/HOSTINGER.md](docs/HOSTINGER.md) |
| Instalação num servidor (Hostinger) com HTTPS automático, backup diário e atualização em um comando | [servidor/LEIA-ME.md](servidor/LEIA-ME.md) |

## Rodar pelo GitHub (Codespaces)

[![Abrir no GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/Gabrielnassa/PRISMA-OS?ref=claude/session-vagl59)

Sem instalar nada: o botão cria um Codespace (computador na nuvem do GitHub) que prepara o banco, o site e o worker. O endereço é privado, só a sua conta do GitHub abre. O passo a passo abre sozinho no Codespace ([.devcontainer/COMO-USAR.md](.devcontainer/COMO-USAR.md)). O GitHub desliga o Codespace depois de 30 minutos parado e apaga Codespaces sem uso por muito tempo, então faça backups.

## Instalar num servidor (acesso de qualquer lugar)

Num VPS da Hostinger (ou outro Ubuntu) com um domínio: `sudo bash servidor/instalar.sh` instala tudo com HTTPS, backup diário e o primeiro acesso. Passo a passo em [servidor/LEIA-ME.md](servidor/LEIA-ME.md). É o caminho para publicar nas redes sociais.

## Instalar no seu Mac (uso interno da agência)

Sem programar nada: instale o Docker Desktop, abra a pasta [`mac`](mac/) e dê dois cliques em **Iniciar PRISMA OS**. O passo a passo completo, com backup, chave da IA e atualização, está em [mac/LEIA-ME.md](mac/LEIA-ME.md).

## Requisitos

- Node.js 22+
- PostgreSQL 16 (local, Docker ou gerenciado — inclusive Supabase Postgres)
- Uma chave da API Anthropic para gerar conteúdo com IA (opcional para explorar o sistema: veja *modo demonstração*)

## Início rápido (desenvolvimento)

```bash
npm install

# 1. Banco local (escolha uma opção)
docker compose up -d postgres                 # cria papéis e bancos automaticamente
# ou, com um PostgreSQL já instalado:
PGUSER=postgres ./scripts/setup-local-db.sh

# 2. Configuração
cp .env.example .env                          # ajuste senhas e, se tiver, ANTHROPIC_API_KEY ou OPENAI_API_KEY

# 3. Migrations (cria tabelas, políticas de RLS e concede o papel da aplicação)
npm run db:migrate

# 4. Primeiro administrador e organização (a senha é pedida no terminal)
npm run admin:create -- --org "Minha Agência" --name "Seu Nome" --email voce@agencia.com

# 5. Aplicação + worker de tarefas
npm run dev                                   # http://localhost:3000
```

Sem nenhuma chave de IA, defina `AI_PROVIDER=demo` para testar o fluxo completo: os textos são montados a partir do próprio briefing, **sem IA**, e tudo fica identificado como "Demonstração" na interface e no banco. O modo demonstração é bloqueado quando `NODE_ENV=production`.

## Comandos

| Comando | Para quê |
| --- | --- |
| `npm run dev` | Next.js + worker juntos |
| `npm run dev:web` / `npm run worker` | Cada processo separadamente |
| `npm run db:migrate` | Aplica migrations pendentes (usa `MIGRATION_DATABASE_URL`) |
| `npm run admin:create -- --org … --name … --email …` | Cria organização e proprietário |
| `npm run atividade -- --email …` | Liga a página Atividade para uma conta proprietária (`-- --desligar` desfaz) |
| `npm run acessos` | Deixa só dois logins: a conta principal e a do sócio |
| `npm run member:add -- --org … --email … --role …` | Operador: vincula uma conta existente a outra organização |
| `npm run user:reset-password -- --email …` | Operador: define uma senha nova (quem esqueceu a sua) e libera o bloqueio de login |
| `npm run build` / `npm start` | Build e execução de produção |
| `npm run typecheck` / `npm run lint` | TypeScript estrito e ESLint |
| `npm test` | Testes unitários + integração (PostgreSQL real) |
| `npm run test:e2e` | Testes de aceitação no navegador (Playwright) |
| `npm run render:samples -- <pasta>` | Renderiza todos os templates com conteúdo de exemplo |

Os testes de integração e E2E usam os bancos `prisma_os_test` e `prisma_os_e2e` (criados pelos scripts acima) e **apagam o schema desses bancos** a cada execução.

## Documentação

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — módulos, modelo de dados, fluxo de geração, motor de layout, skills
- [docs/SECURITY.md](docs/SECURITY.md) — isolamento, autenticação, permissões, LGPD, injeção de prompt
- [docs/OPERATIONS.md](docs/OPERATIONS.md) — implantação, variáveis, backup e restauração, saúde, logs, atualização
- [docs/IAS.md](docs/IAS.md) — Claude, ChatGPT, Gemini e Muse: chaves, escolha por tarefa, reserva e comparação
- [docs/CAMPANHAS.md](docs/CAMPANHAS.md) — campanhas da Meta, do Google e do TikTok: como conectar, como o veredito funciona, limites
- [docs/CRIATIVOS.md](docs/CRIATIVOS.md) — variações de anúncio, imagem e vídeo com IA: chaves, custos, falhas
- [docs/AGENCIA.md](docs/AGENCIA.md) — financeiro da agência e concorrentes
- [docs/CONSULTOR.md](docs/CONSULTOR.md) — o agente que avalia cada cliente, conversa e coordena os especialistas
- [docs/STATUS.md](docs/STATUS.md) — relatório da etapa: o que foi entregue, testes executados, pendências e riscos
- [docs/DECISIONS.md](docs/DECISIONS.md) — decisões técnicas e alternativas consideradas

## Licenças de terceiros

Fontes empacotadas via `@fontsource/*` (Inter, DM Sans, Montserrat, Nunito, Space Grotesk, Playfair Display, Lora, Bebas Neue) sob SIL Open Font License 1.1. Os templates são originais; nenhum material de Canva, Cut.Pro, TAOS OS ou outros produtos foi copiado.
