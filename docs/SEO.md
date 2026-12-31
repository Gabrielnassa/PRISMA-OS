# SEO: busca do Google

Em **SEO**, o PRISMA mostra como o site de cada cliente aparece na busca do Google e o que melhorar primeiro. Os dados
vêm do Google Search Console, a ferramenta oficial e gratuita do Google. É só leitura: o PRISMA não altera o site.

## Como conectar

1. No Google Cloud, use o mesmo projeto das chaves do YouTube e do Google Ads e ative a **Search Console API**.
2. Na tela de consentimento, inclua o escopo `webmasters.readonly`. Publique o app: em teste, o Google derruba o acesso a
   cada 7 dias.
3. Peça ao dono de cada site para incluir a conta Google da agência como usuária no Search Console. Site que ainda não
   está lá precisa ser confirmado primeiro, e os números só contam a partir dessa data.
4. Em **Integrações → Busca do Google**, entre com a conta da agência. O endereço de retorno é o mesmo do YouTube
   (`/api/conexoes/google/retorno`).
5. Em **SEO → Ligar site**, escolha o cliente e o site. Cada cliente tem um site.

## O que aparece

- Cliques, aparições, CTR e posição média em 28 dias, contra os 28 anteriores. O Google fecha os números com 2 a 3 dias
  de atraso, e a tela diz até que dia vão.
- Aparições nas respostas por IA da busca, quando o Google informa para aquele site.
- Parte dos cliques que veio de buscas pelo nome do cliente.
- Cliques por semana, principais buscas e páginas.

A leitura roda uma vez por dia. **Atualizar agora** pede uma leitura na hora.

## O que melhorar

As sugestões saem de regras fixas, sem IA e sem custo (`src/lib/seo/opportunities.ts`):

| Aviso | Quando aparece |
| --- | --- |
| Perdendo cliques | a página recebeu bem menos cliques que no período anterior |
| Aparece bem e recebe pouco clique | boa posição, com CTR muito abaixo do normal do próprio site |
| Perto do topo | já está na primeira página ou logo depois, com muitas aparições |
| Duas páginas disputam a mesma busca | o Google divide as aparições entre duas páginas |
| Sem página forte para a busca | muitas aparições em posição baixa |

**Criar conteúdo** leva a busca para a tela Criar, já com o pedido escrito. O Consultor usa os mesmos dados, e o Claude
conectado pelo MCP lê com a ferramenta `busca_google`.

## O que foi testado

Login, lista de sites, leitura, conexão caída, limite do Google, regras e isolamento por cliente, **contra uma API
simulada**. Nenhuma conta real do Search Console foi conectada ainda.
