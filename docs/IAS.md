# IAs: Claude, ChatGPT, Gemini e Muse

O PRISMA OS escreve com quatro IAs. Uma chave já basta. Com duas ou mais, você escolhe qual faz cada tarefa e uma cobre
a outra quando cai.

## Conectar

Em **Integrações > Inteligência artificial**, abra a IA, cole a chave, salve e use **Testar** (a chamada custa poucos
tokens). Só proprietário e administrador mexem nas chaves. A chave fica criptografada no banco com `APP_SECRET_KEY` e
não volta para a tela: aparece só o final dela.

| IA | Onde criar a chave | Começa com | Variável no servidor |
| --- | --- | --- | --- |
| Claude (Anthropic) | platform.claude.com > API keys; crédito em Billing | `sk-ant-` | `ANTHROPIC_API_KEY` |
| ChatGPT (OpenAI) | platform.openai.com > API keys; crédito em Billing. A assinatura do ChatGPT não inclui a API | `sk-` | `OPENAI_API_KEY` |
| Gemini (Google) | aistudio.google.com > API keys, com cobrança ativada no projeto | `AIza` (chaves novas podem variar) | `GEMINI_API_KEY` |
| Muse (Meta) | dev.meta.ai > API keys; aparece uma vez só | `LLM_` | `MUSE_API_KEY` |

A chave também pode ficar na configuração do servidor, na variável da tabela. Ela tem prioridade sobre a salva na tela.

**Gemini e dados de clientes.** No plano gratuito, o Google usa e pode ler o que é enviado. Use uma chave com cobrança
ativada: no plano pago, o conteúdo não é usado para melhorar os produtos do Google.

## Gastar pouco ou nada

**Recomendado: Claude Haiku 5.5.** A conta da API pede uma compra mínima de US$ 5, sem mensalidade. Uma peça envia
perto de 3 mil tokens e recebe até 3 mil, contando o raciocínio: cerca de US$ 0,002 no Haiku, 0,04 no Sonnet 5.6 e 0,07 no
Opus 5.6. É uma estimativa a partir do tamanho dos pedidos; o valor real aparece em Custos. Ponha um teto em
**Custos** e deixe o Opus só para a peça que precisar.

**De graça, para testar: Gemini 3.8 Flash.** A chave do AI Studio funciona sem cartão, com limite diário que o Google
mostra na conta. O Google usa e pode ler o que é enviado: teste com um cliente inventado, não com dados reais.

O que não serve hoje:

| Serviço | Por quê |
| --- | --- |
| NVIDIA (build.nvidia.com) | O acesso gratuito é só para desenvolvimento e teste; uso em produção exige licença |
| Groq | 100 pedidos por dia e 8 mil tokens por minuto: uma linha editorial pode passar do limite. Não está no PRISMA |
| OpenRouter, modelos gratuitos | 50 pedidos por dia, e cada modelo tem a própria regra de uso dos dados. Não está no PRISMA |
| Mistral | O plano gratuito não inclui API |
| Cerebras | Só US$ 5 de teste, por 30 dias |
| ChatGPT e Muse | As páginas de preço não mostram nível gratuito para os modelos usados aqui |

Regras de serviços gratuitos mudam sem aviso. Confira antes de depender de um.

## Escolher

| Modelo | Entrada / saída (US$ por milhão de tokens) | Bom para |
| --- | --- | --- |
| Claude Opus 5.6 e 5.5 | 4,00 / 20,00 | textos finais e linha editorial |
| Claude Sonnet 5.6 | 2,00 / 10,00 | textos do dia a dia pela metade do preço |
| Claude Haiku 5.5 | 0,10 / 0,50 | volume: pautas e revisões simples |
| GPT-6.1 Sol | 2,00 / 10,00 | textos do dia a dia |
| GPT-6.1 Terra | 1,00 / 5,00 | volume |
| GPT-6 Astra | 10,00 / 50,00 | casos difíceis |
| Gemini 3.8 Flash | 1,50 / 7,50 desde 01/01/2027 | pautas e rascunhos |
| Muse Spark 1.3 | 1,25 / 4,25 | pautas e rascunhos |

Preços lidos nas páginas oficiais em 01/01/2027. Se mudarem, ajuste em Custos. A coluna "bom para" é um ponto de
partida. Para decidir com os seus clientes, use Comparar IAs.

O raciocínio do modelo é cobrado como saída em todas elas. O preço do Haiku vale para pedidos de até 100 mil tokens;
acima disso custa 5 vezes mais, e o sistema ainda calcula pelo preço menor (os pedidos daqui ficam bem abaixo disso).

### Qual IA faz o quê

A tabela em Integrações lista as tarefas: linha editorial, pautas, textos das peças, revisão e skills da agência (todas
juntas). Em **Automática**, o Claude vem primeiro, se estiver conectado, e outra IA conectada fica de reserva.
`AI_PROVIDER` no servidor muda quem vem primeiro.

A reserva assume quando a principal está fora do ar, no limite de uso (depois de uma nova tentativa), sem crédito, com a
chave recusada, sem acesso ou com o modelo inexistente. Ela não assume quando o modelo recusa o pedido por política,
quando o pedido é inválido e quando a resposta vem cortada ou fora do formato. Cada tentativa aparece em Custos com o
próprio valor, e a da reserva leva a etiqueta "reserva". Integrações avisa se a última chamada falhou por causa da conta.

A reserva recebe os mesmos dados do cliente que a principal. Se um cliente não pode ter dados em certa IA, não a
conecte ou escolha "Sem reserva" nas tarefas.

### Comparar IAs

Em **Skills > Comparar IAs**, o mesmo pedido vai para 2 ou 3 modelos (com uma chave só, dá para comparar os modelos
dela). As respostas aparecem como A, B e C, em ordem sorteada. Depois do voto, a tela mostra quem é quem, o custo e o
tempo. O placar soma os votos por tarefa e não muda a escolha das tarefas sozinho. Cada modelo comparado é uma chamada
paga e conta no teto do cliente.

## Para quem mantém o sistema

- Os modelos oferecidos ficam em `src/lib/ai-catalog.ts`. Modelo novo precisa de tarifa em `DEFAULT_PRICES` e numa
  migration (um teste confere).
- `ANTHROPIC_MODEL`, `OPENAI_MODEL`, `GEMINI_MODEL` e `MUSE_MODEL` mudam o modelo padrão de cada IA.
- Trocar ou perder `APP_SECRET_KEY` deixa as chaves salvas ilegíveis: a tela avisa e basta salvar de novo.
- ChatGPT e Muse usam a Responses API com esquema estrito. O Gemini usa `generateContent` com
  `responseFormat.text.schema`; `responseSchema` e a forma antiga com JSON Schema estão marcadas como descontinuadas na
  referência da API. Nos três, o pedido vai com `store: false`.
- O fallback do servidor da Anthropic (recusas por política) não é enviado ao Haiku, que não o aceita.

**O que foi conferido e o que não foi.** Os quatro provedores foram testados contra respostas simuladas, porque não há
chaves neste ambiente. No Gemini, os campos do pedido foram conferidos na referência pública da API e pelo servidor real
com uma chave inválida, que aceitou o formato e recusou só a chave. Falta uma geração real em cada IA: conecte, use Testar
e gere uma peça. Também não foram confirmados o formato exato das recusas do Muse (tratadas como as da OpenAI) e os
textos com que o Google avisa que o crédito acabou.
