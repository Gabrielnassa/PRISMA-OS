# Execução do plano "sistema completo de marketing"

Plano aprovado em 29/12/2026: https://claude.ai/artifact/MyhK31nvuZFkHzF1dCDr86. Este arquivo guarda o ponto em que o
trabalho está, para uma sessão retomar de onde a anterior parou.

## Etapas

| Etapa | Entrega | Migration | Situação |
| --- | --- | --- | --- |
| 2 | Hostinger sem VPS: tarefa agendada, arquivos no Supabase, agenda recorrente, publicação pelo GitHub | 0008 | em andamento |
| 3 | Várias IAs: Claude, ChatGPT, Gemini e Muse, escolha por tarefa, reserva, Comparar, custos | 0009 | em andamento |
| 4 | Campanhas da Meta: leitura diária, metas por cliente, veredito, causa e recomendação | 0010 | em andamento |
| 5 | Equipe de agentes (coordenador e especialistas) e MCP do PRISMA | 0011 | a fazer |
| 6 | Rotina: Início com "Precisa de você", alertas, resumo da semana, anúncios no relatório | 0012 | a fazer |
| 7 | Ações na Meta com aprovação: pausar, religar e mudar verba, com medição do resultado | 0013 | a fazer |
| 8 | Criativos com IA: imagem e vídeo a partir do anúncio fraco | 0014 | a fazer |
| 9 | Google Ads, TikTok Ads e telas restantes do briefing | 0015 | a fazer |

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
