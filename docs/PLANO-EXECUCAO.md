# Execução do plano "sistema completo de marketing"

Plano aprovado em 29/12/2026: https://claude.ai/artifact/MyhK31nvuZFkHzF1dCDr86. Este arquivo guarda o ponto em que o
trabalho está, para uma sessão retomar de onde a anterior parou.

## Etapas

| Etapa | Entrega | Migration | Situação |
| --- | --- | --- | --- |
| 2 | Hostinger sem VPS: tarefa agendada, arquivos no Supabase, agenda recorrente, publicação pelo GitHub | 0008 | pronta (falta testar nas contas reais) |
| 3 | Várias IAs: Claude, ChatGPT, Gemini e Muse, escolha por tarefa, reserva, Comparar, custos | 0009 | pronta (falta testar com chaves reais) |
| 4 | Campanhas da Meta: leitura diária, metas por cliente, veredito, causa e recomendação; CPA, CPC, CPM, CPL, CTR, ROAS | 0010 | pronta (falta testar numa conta real da Meta) |
| 5 | Funil e resultados: leads (CRM), MQL, SQL, página de destino, CAC, LTV, MRR, ARR, churn, NPS, ROI, glossário | 0011 | pronta |
| 6 | Consultor (agente que avalia o que está na tela, diz o que está bom, ruim e como melhorar, e conversa), equipe de especialistas que ele coordena e MCP do PRISMA | 0012 (MCP), 0015 | pronta (falta testar com IA real) |
| 6b | Dois logins (`npm run acessos`), conta principal com a atividade da equipe, troca do próprio login | 0013 | pronta; a conta principal virou opcional na 0034 |
| 6c | Melhor dia e horário para postar, com agendamento em um clique | 0014 | pronta |
| 7 | Rotina: Início com "Precisa de você", contadores no menu, resumo do dia e da semana, anúncios e leads no relatório | 0016 | pronta |
| 8 | Design impecável em todas as telas (referências estudadas: Linear, Vercel, Brex, Ramp, Raycast e IBM Carbon) | | pronta: login, filtros que aplicam sozinhos, acessibilidade (axe), capturas, ordenação e ações em lote nas tabelas |
| 9 | Ações na Meta com aprovação: pausar, religar e mudar verba, com medição do resultado | 0017 | pronta (falta testar numa conta real da Meta) |
| 10 | Criativos com IA: imagem e vídeo a partir do anúncio fraco | 0018 | pronta (falta testar com chaves reais; ver `docs/CRIATIVOS.md`) |
| 11 | Expansão: SEO (Search Console), Google Ads, TikTok Ads, UGC com autorização de uso, imprensa e influenciadores | 0019 a 0021 | pronta (falta testar com contas reais; ver `docs/SEO.md` e `docs/PARCERIAS.md`) |
| 12 | Menu por trabalho, Início por cliente, duas etapas no login, trava de autorização na publicação, busca e parcerias no relatório, cópia dos arquivos | 0022 a 0025 | pronta (falta testar a cópia numa conta real) |
| 13 | Anúncio novo na Meta a partir do criativo, sempre pausado | 0026 | pronta (falta testar numa conta real da Meta; ver `docs/CRIATIVOS.md`) |
| 14 | Financeiro da agência e concorrentes | 0027 e 0028 | pronta (falta testar a leitura de concorrentes numa conta real; ver `docs/AGENCIA.md`) |
| 15 | Avisos de falha, primeiros passos, seguidores, proposta com contrato e correções dos quatro testadores | 0029 a 0033 | pronta (falta testar seguidores e avisos por e-mail com contas reais) |
| 16 | Recuperar a senha pela tela, criativo escrito à mão, arrastar no calendário, clientes no convite, teste de restauração | 0034 | pronta (falta testar o e-mail com conta real) |

Meta do dono: testar o sistema na segunda-feira, 04/01/2027.

A etapa 1 (merge do PR, repositório privado, Claude ligado ao MCP da Meta) depende do dono.

## Regras que valem para todas

- Nada simulado: sem chave ou conta conectada, a tela diz o que falta. Integração testada só contra respostas simuladas
  é descrita assim na documentação.
- Nenhuma mudança em campanha, verba ou publicação sem aprovação de uma pessoa, registrada na auditoria.
- Segredos só em variável de ambiente ou criptografados no banco (`src/server/crypto/secrets.ts`).
- Isolamento por cliente em toda tabela nova (RLS), com teste.
- Migration nova para cada mudança; nunca editar uma aplicada.
- Sistema visual em `docs/design/SISTEMA.md`; o `npm run lint` confere.
- Antes de cada envio: `format:check`, `lint`, `typecheck`, `knip` e `test`. Navegador e capturas quando a tela muda.

## Pendências técnicas

- A comparação visual tolera 0,5% de diferença. Trechos que mudam com o dia levam `data-dia` e ficam mascarados.
- As telas que mudam com o dia (Consultor, Campanhas, SEO, Parcerias, Resultados, Financeiro) ficam fora da comparação visual; os roteiros de navegador cobrem.
