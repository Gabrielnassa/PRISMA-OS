# Consultor

O agente que olha os dados de cada cliente e diz o que está ruim, o que dá para melhorar e o que está bom. Ele só
recomenda: não aprova, não publica, não muda verba e não fala com o cliente.

## Onde usar

- **O que melhorar?**, no alto da barra lateral: abre o painel sobre qualquer tela. Na tela de um cliente, campanha,
  lead ou peça, ele já sabe de quem falar. Nas outras, pergunta.
- **Consultor**, no menu: todos os clientes, do que mais precisa de atenção para o melhor, com o primeiro passo de cada um.
- **Ouvir**: lê em voz alta com a voz do próprio navegador. Nada sai do aparelho. O botão some onde o navegador não
  tem esse recurso.

## Três níveis

| Nível | De onde vem | Custo |
| --- | --- | --- |
| Observações | Regras fixas sobre os dados guardados (`src/lib/consultant/findings.ts`) | Nenhum, funciona sem IA |
| Conversa | Uma chamada de IA por pergunta, com os dados do cliente, a peça aberta e as últimas 12 mensagens | 1 chamada |
| Análise da equipe | Especialistas de estratégia, criativo, tráfego e funil em separado; o Consultor confere, decide as contradições e monta o plano de 7 dias | até 5 chamadas |

Tráfego fica de fora sem campanha lida, e funil fica de fora sem lead. Se um especialista falha, a análise segue e diz
quem faltou. A análise roda em segundo plano: na Hostinger, anda a cada chamada da tarefa agendada.

A IA de cada tarefa se escolhe em Integrações, "Qual IA faz o quê". Tudo conta no teto do cliente.

## Resumo automático

As mesmas regras alimentam o Início ("Precisa de você") e um aviso às 7h30 (horário de São Paulo), sem IA e sem custo:

- **Segunda**: todos os pontos ruins, no sino, e a lista completa por e-mail, se o e-mail estiver configurado em Integrações.
- **Terça a sexta**: só o que ficou ruim desde o último aviso, no sino. Sem novidade, sem aviso.

Cada pessoa recebe só os clientes que acessa. Depende da tarefa agendada (na Hostinger, `/api/tarefas`).

## Cuidados

- Nome, telefone e e-mail de leads nunca vão para a IA: só as contagens (há teste).
- Número escrito pela IA que não está nos dados do cliente aparece como "Confira antes de usar". A conferência pega
  valores em reais, porcentagens e números a partir de 100; não prova que a conclusão está certa.
- Recomendação de campanha marcada como feita ou descartada não volta como pendência.
- Quem tem acesso ao cliente lê a conversa; perguntar exige a permissão de criar conteúdo.
- A conversa é uma por cliente, compartilhada pela equipe. "Nova conversa" começa sem o histórico; a anterior fica
  guardada no banco.

## Pelo Claude (MCP)

As ferramentas `consultor`, `campanhas`, `busca_google`, `parcerias`, `funil` e `resultados` entregam os mesmos dados ao Claude conectado. Todas são só leitura.

## O que foi testado

Regras, isolamento por cliente, conversa, repetição sem cobrar de novo, falhas e análise da equipe, com uma IA falsa
nos testes. **Nenhuma IA de verdade respondeu ainda**: a qualidade das respostas precisa ser avaliada com a chave conectada.
