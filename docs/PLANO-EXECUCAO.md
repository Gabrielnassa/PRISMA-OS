# Execução do plano "sistema completo de marketing"

Plano aprovado em 29/12/2026: https://claude.ai/artifact/MyhK31nvuZFkHzF1dCDr86. Este arquivo guarda o ponto em que o
trabalho está, para uma sessão retomar de onde a anterior parou.

## Etapas

| Etapa | Entrega | Migration | Situação |
| --- | --- | --- | --- |
| 2 | Hostinger sem VPS: tarefa agendada, arquivos no Supabase, agenda recorrente, publicação pelo GitHub | 0008 | pronta (falta testar nas contas reais) |
| 3 | Várias IAs: Claude, ChatGPT, Gemini e Muse, escolha por tarefa, reserva, Comparar, custos | 0009 | em andamento |
| 4 | Campanhas da Meta: leitura diária, metas por cliente, veredito, causa e recomendação; CPA, CPC, CPM, CPL, CTR, ROAS | 0010 | em andamento |
| 5 | Funil e resultados: leads (CRM), MQL, SQL, página de destino, CAC, LTV, MRR, ARR, churn, NPS, ROI, glossário | 0011 | em andamento |
| 6 | Consultor (agente que avalia o que está na tela, diz o que está bom, ruim e como melhorar, e conversa), equipe de especialistas que ele coordena e MCP do PRISMA | 0012 (MCP), 0014 | MCP pronto; Consultor a fazer |
| 6b | Dois logins (`npm run acessos`), conta principal com a atividade da equipe, troca do próprio login | 0013 | pronta |
| 7 | Rotina: Início com "Precisa de você", alertas, resumo da semana, anúncios e funil no relatório | 0015 | a fazer |
| 8 | Design impecável em todas as telas (referências estudadas: Linear, Vercel, Brex, Ramp, Raycast e IBM Carbon) | | a fazer |
| 9 | Ações na Meta com aprovação: pausar, religar e mudar verba, com medição do resultado | 0016 | a fazer |
| 10 | Criativos com IA: imagem e vídeo a partir do anúncio fraco | 0017 | a fazer |
| 11 | Expansão: SEO (Search Console), Google Ads, TikTok Ads, UGC com autorização de uso, imprensa e influenciadores | 0018 | a fazer |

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
