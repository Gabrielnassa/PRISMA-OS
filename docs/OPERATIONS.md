# Operação e implantação

## GitHub Codespaces

`.devcontainer/` define o ambiente: contêiner de aplicação (Node 22 + cliente do PostgreSQL 16) e PostgreSQL 16, com senhas aleatórias geradas antes de os contêineres subirem (`gerar-senhas.sh`, em `.devcontainer/.env`, fora do Git). Na criação, `preparar.sh` instala dependências, aplica migrations e faz o build; a cada início, `iniciar.sh` aplica migrations e sobe site e worker em segundo plano (PIDs em `/tmp/prisma-*.pid`, registros em `/tmp/prisma-*.log`). `APP_URL` é o endereço encaminhado da porta 3000 (`https://<codespace>-3000.<domínio>`), declarado em `serverActions.allowedOrigins` porque o proxy do Codespaces reescreve o host. A chave da IA vem do segredo de Codespaces `ANTHROPIC_API_KEY`. Backups (`backup.sh`) usam o mesmo formato da instalação no Mac.

## Instalação local no Mac (Docker)

Para uso interno num único computador, a pasta `mac/` traz atalhos de dois cliques (iniciar, parar, backup, restaurar, atualizar, chave da IA, redefinir senha) sobre `mac/compose.yml`: PostgreSQL, migrations, web e worker a partir da mesma imagem (`Dockerfile`). As senhas do banco são geradas na primeira execução em `~/.prisma-os/config.env`, a porta fica presa a `127.0.0.1` e os dados ficam nos volumes `prisma-os_pgdata` e `prisma-os_storage`. Guia para o usuário: [mac/LEIA-ME.md](../mac/LEIA-ME.md). O mesmo `Dockerfile` e o mesmo compose servem de ponto de partida para um VPS.

## Processos

| Processo | Comando | Função |
| --- | --- | --- |
| Web | `npm run build && npm start` | Interface, Server Actions e rotas `/api/*` |
| Worker | `npm run worker` | Fila de tarefas (geração de conteúdo), novas tentativas e recuperação de tarefas interrompidas |
| Migrations | `npm run db:migrate` | Executar a cada implantação, **antes** de subir a nova versão |

Web e worker precisam do mesmo código, das mesmas variáveis e do mesmo armazenamento de arquivos. É possível rodar vários workers: a reserva usa `FOR UPDATE SKIP LOCKED`.

## Variáveis de ambiente

Veja `.env.example`. As essenciais:

| Variável | Obrigatória | Descrição |
| --- | --- | --- |
| `DATABASE_URL` | sim | Usuário de **login da aplicação** (não dono das tabelas) |
| `MIGRATION_DATABASE_URL` | para migrations | Usuário proprietário do schema |
| `APP_URL` | recomendada | URL pública (verificação de origem das rotas de API) |
| `ANTHROPIC_API_KEY` | para IA | Chave da API Anthropic; as chaves de IA também podem ser salvas em Integrações. Sem nenhuma, a criação manual continua funcionando |
| `ANTHROPIC_MODEL` | não | Padrão `claude-opus-5-5` |
| `ANTHROPIC_EFFORT` | não | Vazio = esforço de cada skill (ideias `low`; textos e revisão `medium`). `low`…`max` força o mesmo esforço para todas |
| `ANTHROPIC_FALLBACKS` | não | `default` (fallback do servidor em recusas por política) ou `off` |
| `OPENAI_API_KEY` | para IA (alternativa) | Chave da API OpenAI (ChatGPT), criada em platform.openai.com → API keys. A assinatura do ChatGPT não inclui chave de API |
| `OPENAI_MODEL` | não | Padrão `gpt-6.1-sol`. Outros da lista oficial do SDK: `gpt-6-astra` (topo, mais caro), `gpt-6.1-terra` (mais barato) |
| `OPENAI_EFFORT` | não | Vazio = esforço de cada skill; `low`…`max` força o mesmo para todas |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | não | Gemini (Google). Modelo padrão `gemini-3.8-flash`. Para dados de clientes, chave com cobrança ativada |
| `MUSE_API_KEY`, `MUSE_MODEL` | não | Muse (Meta), chave de dev.meta.ai. Modelo padrão `muse-spark-1.3` |
| `STORAGE_LOCAL_DIR` | não | Diretório dos arquivos (padrão `./storage`) — use volume persistente |
| `TRUST_PROXY` | não | `true` somente atrás de **um** proxy confiável que acrescenta o IP do cliente ao `X-Forwarded-For` (usa-se o último valor). Sem isso, o limite de tentativas de login usa o e-mail e um limite global para IP desconhecido |
| `AI_PROVIDER` | não | `anthropic`, `openai`, `gemini` ou `muse`: qual IA vem primeiro na escolha automática (sem ele, Claude, se conectado). `demo` (bloqueado em produção) e `none` desligam as IAs de verdade |
| `AI_TIMEOUT_MS` | não | Tempo limite por chamada à IA (padrão 180000) |
| `JOB_LOCK_TIMEOUT_MS` | não | Reserva de uma tarefa sem renovação antes de ser considerada abandonada (padrão 600000; o worker renova a cada ¼ desse valor) |
| `GENERATION_RATE_PER_MINUTE` | não | Gerações e chamadas interativas de IA por pessoa por minuto (padrão 10) |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | para o Google Drive | Chave JSON (inteira ou em base64) de uma conta de serviço do Google com a API do Drive ativada |
| `DRIVE_IMPORT_MAX_MB` | não | Limite por arquivo importado do Drive (padrão 100 MB; o envio pela tela segue `MAX_UPLOAD_MB`) |
| `META_ACCESS_TOKEN` | para o @ do Instagram | Token da Meta com `instagram_basic` e `pages_read_engagement` (veja abaixo). Sem ele, a sugestão de cores funciona só por imagens |
| `META_IG_USER_ID` | para o @ do Instagram | ID numérico da conta comercial do Instagram **da agência** (quem faz a consulta) |
| `META_GRAPH_VERSION` | não | Versão da Graph API (padrão `v23.0`) |
| `META_ADS_VERSION` | não | Versão da API de Marketing da Meta usada em Campanhas (padrão `v27.0`; veja `docs/CAMPANHAS.md`) |
| `GOOGLE_ADS_VERSION` | não | Versão da Google Ads API usada em Campanhas (padrão `v26`) |
| `APP_SECRET_KEY` | para salvar chaves de IA, redes, campanhas, e-mail e webhooks | Chave mestra (32+ caracteres) que criptografa as credenciais guardadas no banco |
| `META_APP_ID`, `META_APP_SECRET` | não | App da Meta (alternativa a salvar em Integrações; tem prioridade) |
| `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET` | não | App da TikTok (idem) |
| `TIKTOK_ADS_APP_ID`, `TIKTOK_ADS_APP_SECRET` | não | App do TikTok for Business, para ler anúncios (idem) |
| `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` | não | Cliente OAuth do Google para o YouTube, o Google Ads e o Search Console (idem) |

Variáveis definidas com valor vazio (como no `.env.example`) valem como não definidas.

## Banco de dados

### Papéis

A aplicação **não pode** conectar como dona das tabelas, senão o RLS deixa de valer. Crie dois usuários:

```sql
CREATE ROLE prisma_owner LOGIN CREATEROLE PASSWORD '...';   -- migrations
CREATE ROLE prisma_app_login LOGIN PASSWORD '...';          -- aplicação e worker
CREATE DATABASE prisma_os OWNER prisma_owner;
```

`npm run db:migrate` cria o papel `prisma_app` (se não existir), aplica as migrations e concede `prisma_app` ao usuário de `DATABASE_URL`. Se `DATABASE_URL` usar o mesmo usuário das migrations, o script avisa e `/api/health` passa a responder 503.

**Supabase**: use a string de conexão do Postgres do projeto. Rode as migrations com o usuário `postgres` (tem `CREATEROLE`) e crie um usuário de login separado para a aplicação. A autenticação é própria (tabela `users`), independente do Supabase Auth.

### Migrations

- Arquivos em `db/migrations`, aplicados em ordem, cada um numa transação; registro em `prisma_meta.schema_migrations` com checksum.
- Migrations já aplicadas **não podem ser editadas** (o checksum divergente interrompe a execução). Crie sempre um novo arquivo.
- Não há "down migrations": a reversão é feita restaurando o backup feito antes da implantação (veja abaixo).

## Primeiro administrador

```bash
npm run admin:create -- --org "Nome da Agência" --name "Nome" --email admin@agencia.com
```

A senha é pedida no terminal sem eco (ou lida de `ADMIN_PASSWORD` em automações). O script cria a organização, o proprietário e as tarifas iniciais documentadas (modelo padrão e modelos de fallback). Os demais usuários são criados em **Equipe**: a senha temporária é exibida uma única vez, expira em 7 dias e precisa ser trocada no primeiro acesso (a pessoa é levada a `/trocar-senha` antes de qualquer outra tela). Administradores podem gerar uma nova senha temporária para quem pertence só à sua organização.

### Pessoa que já tem conta em outra organização

Por segurança, convidar um e-mail que já existe **não** vincula a conta existente (isso permitiria descobrir e-mails de outras agências). O operador da plataforma vincula pelo terminal:

```bash
npm run member:add -- --org <slug-da-organização> --email pessoa@exemplo.com --role editor
```

A desativação de um membro vale apenas para a organização que a fez; a conta continua ativa nas demais.

### Senha esquecida

1. **Pelo e-mail:** "Esqueci a senha", no login. Precisa do envio de e-mail configurado em Integrações.
2. **Por quem administra:** senha temporária em **Equipe**.
3. **Sem e-mail e sem ninguém para ajudar:** crie a variável `RECOVERY_CODE` (20 caracteres ou mais) na hospedagem,
   reinicie o site e abra `/recuperar/codigo`. Também desliga as duas etapas de quem perdeu o celular. Apague a
   variável depois.

Pelo terminal do servidor (pede a senha nova duas vezes; também libera o bloqueio por tentativas e encerra as sessões abertas):

```bash
npm run user:reset-password -- --email pessoa@exemplo.com
```

### Celular perdido (duas etapas)

A pessoa entra com um dos códigos de reserva. Sem eles, alguém da administração desliga as duas etapas dela em **Equipe**.
Para a conta principal, só no servidor:

```bash
npm run user:reset-password -- --email pessoa@exemplo.com --desligar-duas-etapas
```

### Atividade da equipe

Numa agência nova ninguém vê a atividade dos outros. Para uma conta proprietária passar a ver:

```bash
npm run atividade -- --email pessoa@exemplo.com
npm run atividade -- --desligar
```

A página **Atividade** mostra também o que aconteceu antes de ligar. Com ela ligada, Configurações avisa a equipe.

## Backup e restauração

Faça backup do **banco** e do **diretório de arquivos** juntos (as versões referenciam arquivos por chave).

```bash
# Backup
pg_dump --format=custom --no-owner "$MIGRATION_DATABASE_URL" > prisma_os-$(date +%F).dump
tar -czf storage-$(date +%F).tgz -C "$STORAGE_LOCAL_DIR" .

# Restauração (banco vazio, papéis já criados)
pg_restore --no-owner --role=prisma_owner -d "$MIGRATION_DATABASE_URL" prisma_os-AAAA-MM-DD.dump
npm run db:migrate            # reaplica concessões ao papel da aplicação
tar -xzf storage-AAAA-MM-DD.tgz -C "$STORAGE_LOCAL_DIR"
```

Recomendações: backup diário com retenção de 30 dias, teste de restauração mensal num ambiente separado e backup imediatamente antes de cada migration.

Teste de 01/01/2027, em ambiente local: banco e arquivos apagados por completo e restaurados com `pg_restore` e
`npm run arquivos -- restaurar`. As 93 tabelas voltaram idênticas, o login funcionou, os 24 arquivos conferiram com o
registro e a senha de e-mail cifrada abriu com a mesma `APP_SECRET_KEY`. Falta repetir com o backup do Supabase.

### Cópia dos arquivos

De hora em hora, o PRISMA copia fotos, vídeos e peças para outro lugar. Configure um dos dois:

| Destino | Variáveis |
| --- | --- |
| Serviço compatível com S3 (Cloudflare R2, Backblaze B2, Amazon S3) | `BACKUP_S3_ENDPOINT`, `BACKUP_S3_REGION`, `BACKUP_S3_BUCKET`, `BACKUP_S3_KEY_ID`, `BACKUP_S3_SECRET` |
| Pasta em outro disco | `BACKUP_DIR` |

```bash
npm run arquivos -- copiar      # copia agora
npm run arquivos -- restaurar   # traz de volta o que falta; nunca substitui o que está no lugar
```

- O que é apagado no PRISMA sai da cópia depois de 30 dias.
- Um arquivo que sumiu sem ser apagado continua na cópia, e **Integrações > Saúde do sistema** avisa.
- A cópia não inclui o banco. Uma pasta no mesmo disco não protege contra a perda do disco.
- Testado com um serviço S3 simulado e com o exemplo de assinatura da documentação da Amazon. Falta testar numa conta real.

## Verificação de saúde

- `GET /api/health` — sem login; responde `200` quando banco, isolamento (RLS efetivo), fila e armazenamento estão OK e `503` caso contrário. Não expõe dados nem segredos.
- Página **Integrações** — mesmo diagnóstico com detalhes e o botão "Testar" (chamada mínima e real à IA, registrada na auditoria).
- Alerta de worker: tarefas na fila há mais de 2 minutos aparecem como "worker possivelmente parado".

### Avisos de falha

A cada 15 minutos o PRISMA confere banco, fila, armazenamento, tarefas, contas desconectadas, leituras paradas há mais de
um dia e o envio de e-mail. O que continuar errado vira aviso no sino e por e-mail (com SMTP configurado), com lembrete em
três dias e um aviso quando volta ao normal. Falhas do sistema vão para a administração; as de um cliente, para quem cuida
dele.

Com o servidor inteiro fora do ar, ele não consegue avisar. Cadastre `https://SEU-ENDERECO/api/health` num monitor externo,
como o UptimeRobot: o endereço responde `503` quando algo essencial falha.

## Logs

Worker, orquestrador e erros inesperados escrevem **JSON por linha** no stdout (`level`, `msg`, ids, duração, tokens, custo, erro). Encaminhe o stdout para a ferramenta de logs da hospedagem. Segredos e conteúdo de briefings não são registrados.

Eventos principais: `worker.started`, `job.started`, `job.succeeded`, `job.retry_scheduled`, `job.failed`, `job.recovered`, `job.recover_failed`, `job.lock_lost`, `job.heartbeat_failed`, `skill.succeeded`, `skill.failed`, `skill.reused`, `action.unexpected_error`, `api.unexpected_error`.

## Implantação e reversão

1. Backup do banco e do armazenamento.
2. `npm ci && npm run build` (o build roda a checagem de tipos).
3. `npm run db:migrate`.
4. Reinicie web e worker (o worker encerra com SIGTERM; tarefas interrompidas voltam para a fila após `JOB_LOCK_TIMEOUT_MS`, e a chamada de IA já concluída é reaproveitada sem nova cobrança).
5. Verifique `GET /api/health` e faça um teste de geração.

Reversão: volte o código para a versão anterior. Se a nova versão aplicou migrations incompatíveis, restaure o backup do passo 1.

## Atualização de dependências

```bash
npm outdated
npm update            # dentro das faixas do package.json
npm audit
npm run typecheck && npm run lint && npm test && npm run test:e2e
```

Atualizações maiores (Next.js, React, SDK da Anthropic, Satori, resvg, Zod) devem ser feitas uma por vez, revisando as notas de versão. O Next.js 16 traz a documentação da versão instalada em `node_modules/next/dist/docs`.

## Templates

Ao criar ou alterar um template, recalibre a capacidade de texto e copie o resultado para o campo `capacity` do template:

```bash
npx tsx scripts/calibrate-capacity.ts [filtro-de-id]
npx vitest run --project unit tests/unit/capacity.test.ts
```

## Pacote mensal, custo estimado e linha editorial

Na página do cliente, aba **Linha editorial**:

- **Pacote mensal** (proprietário e administrador): quantos posts, carrosséis, stories e vídeos o cliente contratou.
- **Custo de IA estimado** do pacote: com execuções reais, usa a média real por peça (do cliente, com pelo menos 3 peças nos últimos 90 dias; senão, a média da agência); antes disso, a tarifa do modelo configurado × um consumo típico (6 mil tokens de entrada e 4 mil de saída por peça), mais a linha editorial do mês. Vídeos não entram (ainda são feitos fora do sistema). O valor é sempre identificado como estimativa; o gasto real fica em Custos.
- **Linha editorial do mês**: a IA propõe uma pauta para cada peça do pacote (formatos intercalados e datas em dias úteis), usando o perfil e a memória da marca e evitando repetir títulos recentes; ou "Montar sem IA" cria os espaços para a equipe escrever. A equipe edita e aprova; na aprovação, cada pauta (menos vídeo) vira uma peça na fila, com fotos da biblioteca do cliente em rodízio. Se o limite por minuto ou o teto de custo interromper, o botão "Criar peças pendentes" continua de onde parou, sem duplicar (a pauta é a chave da peça). Vídeos ficam como itens a marcar como feitos. Excluir uma peça devolve a pauta para "planejada".

## O mês da agência: painel, calendário e entrega

- **Dashboard**: "<mês> por cliente" mostra o pacote produzido × contratado, a situação da linha editorial e o que está parado (aguardando aprovação, para revisar, em geração, com falha), cada item com atalho.
- **Calendário** (menu Operação): as pautas das linhas editoriais de todos os clientes, dia a dia, com a cor da situação; filtro por cliente; no celular, lista por dia.
- **Entrega do mês**: no dashboard ("Entrega (n)") e na aba Linha editorial, um ZIP com todas as peças aprovadas no mês, uma pasta por peça (PNGs, legenda com hashtags e textos alternativos), na ordem da linha editorial. Só entram versões aprovadas; cada download fica na auditoria da peça.
- Na peça: **Copiar legenda** (legenda + hashtags) e **Duplicar peça** (novo rascunho com a versão atual).
- Na visão geral do cliente: **Primeiros passos** até tudo estar pronto (perfil, logotipo, 3 fotos, pacote, linha editorial do mês, IA).

## Google Drive: fotos e vídeos de cada cliente

Na aba **Arquivos** do cliente, cole o link da pasta do Drive e use **Importar agora**: fotos (PNG, JPEG, GIF, SVG), vídeos (MP4, MOV) e PDFs entram na biblioteca do cliente, até 25 por clique, sem repetir (pelo id do arquivo no Drive e pelo conteúdo). Documentos do Google (Docs, Planilhas) ficam de fora. Para configurar:

1. Em console.cloud.google.com, crie um projeto, ative a **Google Drive API** e crie uma **conta de serviço**.
2. Na conta de serviço, gere uma chave **JSON** e defina o conteúdo em `GOOGLE_SERVICE_ACCOUNT_JSON` (no Mac e no Codespaces, prefira em base64: `base64 -w0 chave.json`).
3. Em cada pasta de cliente no Drive, **Compartilhar** com o e-mail da conta de serviço (aparece em Integrações), como **Leitor**.

O acesso é só leitura (`drive.readonly`), pelo fluxo oficial de conta de serviço (JWT assinado). A integração foi testada contra uma API simulada; os domínios do Google não estavam acessíveis neste ambiente.

## Redes sociais, aprovação pelo cliente e avisos

- **Chave de criptografia**: `APP_SECRET_KEY` (32+ caracteres aleatórios, `openssl rand -hex 32`) protege, com AES-256-GCM, as chaves das IAs e dos apps, os tokens das contas e a senha do e-mail guardados no banco. Os scripts do Mac (`~/.prisma-os/config.env`) e do Codespaces (`.devcontainer/.chave-secreta`, também copiada para cada backup) geram sozinhos. Trocar ou perder a chave obriga a cadastrar de novo as chaves das IAs e dos apps, reconectar as contas e salvar o e-mail.
- **Publicação**: guia completo em [REDES-SOCIAIS.md](REDES-SOCIAIS.md). A fila usa as tarefas `social.publish` (com `run_after` para agendamentos e até 6 tentativas que continuam do estado salvo em `publications.provider_state`) e `social.metrics` (um dia depois). As imagens para Instagram e TikTok ficam em `storage/publish/<id>/` só durante o envio, servidas por `/api/publico/publicacao/<id>/<arquivo>` com assinatura HMAC válida por 3 horas.
- **Aprovação pelo cliente**: `/aprovar/<token>` (token de 192 bits, guardado só como hash, vale 14 dias e apenas para o pedido em que foi gerado). A decisão grava `approvals.decided_via = 'client_link'` e o nome informado, e confere o hash da versão como a aprovação da equipe.
- **E-mail**: SMTP salvo em Integrações (Hostinger: `smtp.hostinger.com`, porta 465 com SSL). Tarefa `email.send`; sem SMTP, os avisos não são enfileirados.
- **Webhooks**: POST JSON com `X-Prisma-Event`, `X-Prisma-Timestamp` e `X-Prisma-Signature: sha256=HMAC(segredo, "<timestamp>.<corpo>")`. Só `https` para endereços públicos; até 4 tentativas.
- **Agenda**: `/api/agenda/<token>.ics`, por pessoa, com as pautas do mês anterior a dois meses à frente e as publicações agendadas.

## IAs (Claude, ChatGPT, Gemini e Muse)

Chaves, escolha por tarefa, reserva e comparação: [IAS.md](IAS.md). As chaves podem ser salvas em Integrações ou definidas no servidor (variáveis acima; Mac: atalho **Configurar chave da IA** para Claude e ChatGPT; Codespaces: secrets com os mesmos nomes).

As tarifas da OpenAI (`gpt-6.1-sol`, `gpt-6.1-terra`, `gpt-6-astra`) vieram de agregadores: confira em openai.com/api/pricing e ajuste em Custos. Modelo sem tarifa cadastrada entra no teto por estimativa.

## Instagram: cores da marca pelo @

Em Clientes → Perfil da marca → Identidade visual, "Sugerir cores" lê as cores de imagens do cliente (logotipo, fotos ou print do perfil; PNG, JPEG, GIF ou SVG) e, com a API da Meta configurada, também pelo @ do Instagram: foto de perfil e até 9 posts recentes. A sugestão só preenche o formulário; nada é salvo sem "Salvar perfil da marca".

A mesma conta lê os concorrentes quando o cliente ainda não conectou o Instagram ([AGENCIA.md](AGENCIA.md)).

A consulta usa a API oficial ("Business Discovery" da Graph API com login do Facebook). Nada é raspado do site do Instagram. Funciona para contas **comerciais ou de criador**; contas pessoais e privadas não aparecem. Para configurar:

1. A conta do Instagram **da agência** precisa ser profissional (comercial ou criador) e estar vinculada a uma Página do Facebook.
2. Em developers.facebook.com, crie um app do tipo Empresa e adicione o produto do Instagram (API com login do Facebook).
3. Gere um token de usuário com `instagram_basic`, `instagram_manage_insights` e `pages_read_engagement` (o Explorador da Graph API serve para o primeiro teste) e troque-o por um token de longa duração. Para não expirar, use um usuário do sistema no Gerenciador de Negócios.
4. Descubra o ID da conta do Instagram da agência: `GET /me/accounts?fields=instagram_business_account` com o token.
5. Defina `META_ACCESS_TOKEN` e `META_IG_USER_ID` no ambiente do servidor e reinicie. Em Integrações, o cartão "Instagram: cores da marca pelo @" mostra se está configurado.

Onde definir: servidor → variáveis de ambiente; Mac → acrescente as duas linhas em `~/.prisma-os/config.env` e rode **Iniciar PRISMA OS**; Codespaces → secrets `META_ACCESS_TOKEN` e `META_IG_USER_ID` (mesmo caminho da chave da IA em `.devcontainer/COMO-USAR.md`).

Mensagens de erro da Meta aparecem traduzidas (token expirado, sem permissão, conta não encontrada, limite de consultas). O token vai no cabeçalho `Authorization`, nunca na URL, e as imagens só são baixadas dos domínios da Meta (`fbcdn.net`, `cdninstagram.com`), com limite de 5 MB e tipo conferido. A integração foi testada contra uma API simulada; a primeira consulta real confirma a configuração.

## Exclusão de conteúdos e de clientes

Arquivar continua sendo o caminho reversível. A exclusão definitiva fica com proprietário e administrador:

- **Peças**: na página da peça ("Excluir definitivamente", com confirmação) ou em lote em Conteúdos e na aba Conteúdos do cliente (seleção + confirmação na barra). Apaga versões, aprovações, comentários e relatórios de qualidade. Peças em geração ficam de fora até a geração terminar.
- **Cliente**: Clientes → cliente → Visão geral → "Excluir cliente". A tela lista o que será apagado e só libera o botão com o nome do cliente digitado. Apaga perfil da marca, memória, arquivos (inclusive os já removidos da biblioteca e guardados para versões antigas), peças, limite de custos, tarefas e skills exclusivas dele. Recusa enquanto houver geração na fila ou em andamento.

O que fica, de propósito:

- **Custos**: as execuções de IA continuam nos totais de Custos (o provedor já cobrou), sem vínculo com a peça e sem o texto gerado. As de um cliente excluído aparecem como "Nome (excluído)".
- **Auditoria**: é somente inserção. Registra a exclusão (quem, quando, nome e contagens) e mantém as entradas anteriores, que guardam ações e metadados (por exemplo, nomes de arquivos), não o conteúdo das peças.

Se for preciso apagar também a auditoria de um cliente já excluído (pedido de titular, por exemplo), faça backup e rode:

```sql
BEGIN;
SET LOCAL app.system = 'on';
SET LOCAL app.allow_purge = 'on';   -- libera a exclusão na tabela de auditoria
DELETE FROM audit_logs WHERE client_id = '<uuid>' AND organization_id = '<uuid>';
COMMIT;
```

A exclusão pela interface liga `app.allow_purge` só dentro da própria transação: fora dela, versões e auditoria continuam imutáveis.

## Testes

```bash
npm run typecheck
npm run lint
npm test              # unitários + integração (banco prisma_os_test)
npm run test:e2e      # Playwright (banco prisma_os_e2e, porta 3100, worker incluído)
```

Se a versão do Playwright não encontrar o Chromium instalado, defina `PLAYWRIGHT_CHROMIUM_PATH`.

### CI (GitHub Actions)

`.github/workflows/ci.yml` roda em todo PR e em cada envio para `main`, em dois trabalhos:

- **Formatação, lint, tipos, testes e build**: `format:check`, `lint`, `typecheck`, `knip` (arquivos e dependências sem uso), `npm audit --omit=dev`, `npm test` com PostgreSQL 16 e `npm run build`.
- **Testes de navegador e comparação visual**: dentro da imagem Docker do Playwright, `test:e2e:prod` e `test:visual`. O relatório do Playwright fica anexado à execução por 14 dias.

O banco do CI é preparado por `node scripts/setup-ci-db.mjs` (os mesmos papéis e bancos do `setup-local-db.sh`, sem precisar do `psql`).

### Formatação

Prettier com 120 colunas e ordem das classes do Tailwind. `npm run format` corrige, `npm run format:check` só confere (é o que o CI roda). O pre-commit (husky + lint-staged) formata os arquivos alterados. Commits só de formatação entram em `.git-blame-ignore-revs`; para o `git blame` local ignorá-los: `git config blame.ignoreRevsFile .git-blame-ignore-revs`.

### Dados de demonstração

```bash
npm run seed:demo     # banco do .env; recusa produção e banco que já tenha a agência
```

Cria a "Agência Demonstração" (login `demo@prisma.local` / `demonstracao-123`, ou `DEMO_EMAIL` e `DEMO_PASSWORD`) com 8 clientes e cerca de 60 peças em todos os estados, linhas editoriais, aprovações, publicações com métricas, custos de IA, responsáveis, prazos e avisos. Tudo passa pelos serviços do sistema; a IA é um provedor local do script, sem chamada externa. Para popular de novo, use um banco vazio.

### Comparação visual e capturas

```bash
npm run build
npm run capturas            # regenera as referências e copia para docs/img/telas
npm run capturas -- antes   # idem, para docs/img/antes
npm run capturas -- --conferir   # só compara com as referências, como o CI
```

`npm run capturas` sobe sozinho um PostgreSQL 16.4 da imagem oficial (porta 55432) e o navegador da imagem do Playwright: a ordenação de texto do banco muda a ordem das listas, então um banco local com outra collation não serve de base.

`tests/visual/telas.spec.ts` fotografa 10 telas, em desktop e celular, com os dados de demonstração num build de produção, e compara com `tests/visual/__snapshots__`. Datas e tempos relativos ficam mascarados. As referências são geradas na imagem `mcr.microsoft.com/playwright` da mesma versão do `@playwright/test` (é o que `npm run capturas` faz, e o que o CI usa), para a comparação não acusar diferença só por fonte do sistema. Ao atualizar o `@playwright/test`, atualize a versão da imagem no `ci.yml` e regenere as referências. `docs/img/antes` guarda as telas de antes do redesenho da Fase 1 do briefing (`docs/briefing-melhorias.pdf`).
