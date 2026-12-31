# Funil e resultados

Do clique no anúncio ao lucro do cliente: páginas de destino, leads (CRM), números do mês, NPS e glossário. Banco na
migration `0011_funnel_results.sql`.

## Onde fica

| Tela | O que faz |
| --- | --- |
| `/leads` | Tabela de leads com filtros na URL, conversão e tempo entre etapas, troca de etapa na linha |
| `/leads/novo`, `/leads/importar`, `/leads/[id]` | Cadastro à mão, importação de CSV com conferência, dados e histórico |
| `/leads/paginas` | Páginas de destino, visitas, conversão, comparação de botões (CTA) e gerador de link com UTM |
| Cliente, aba Resultados | Métricas mês a mês, o que falta informar, evolução e formulário dos números do mês |
| `/resultados` | Todos os clientes no mês e a carteira somada |
| `/resultados/nps` | Links de pesquisa, notas e comentários; a pessoa responde em `/nps/<token>`, sem login |
| `/glossario` | Os termos, com a fórmula que o sistema usa |

## Métricas

As definições ficam em `src/lib/metrics` e valem para as telas, o glossário e outros módulos. Três regras:

1. **Vazio não é zero.** Campo não informado deixa a métrica em branco, com a lista do que falta. Divisão por zero
   também sai em branco, com o motivo.
2. **Soma e depois divide.** Um período ou a carteira soma os dados e só então calcula; nunca é média de médias. Entram
   só os meses (ou clientes) com todos os dados daquela métrica, e a tela mostra quantos foram.
3. **Nem tudo se soma.** MRR, ARR, ARPA, LTV, churn e NPS de clientes diferentes não são somados.

| Métrica | Conta |
| --- | --- |
| ROI | (receita × margem bruta − custos) ÷ custos. Custos = anúncios + equipe + ferramentas + agência + vendas |
| ROAS | receita vinda dos anúncios ÷ investimento em anúncios |
| CAC | todos os custos acima ÷ novos clientes |
| CPL | investimento em anúncios ÷ leads com origem em anúncio |
| LTV | ARPA × margem bruta ÷ churn mensal |
| LTV:CAC | LTV ÷ CAC. Regra prática: abaixo de 1 perde dinheiro, de 1 a 3 é apertado, 3 ou mais é saudável |
| ARPA | MRR ÷ clientes ativos no fim do mês (início − cancelados + novos) |
| MRR, ARR | mensalidades ativas no fim do mês; × 12 |
| Churn | cancelados no mês ÷ ativos no início |
| NPS | % de notas 9 e 10 − % de notas 0 a 6 |
| Conversões | por mês de entrada do lead: dos que entraram em maio, quantos chegaram à etapa até hoje. Meses recentes ainda sobem |
| CPA, CPC, CPM, CTR | definidas na biblioteca; os dados vêm do módulo de campanhas |

O LTV supõe receita recorrente e que o cancelamento e o valor médio continuem iguais. Sem nenhum cancelamento no
período não há LTV: use mais meses. As faixas de leitura (LTV:CAC, NPS) são regra prática de mercado, não garantia.

**Investimento em anúncios.** Hoje é digitado no mês. O único ponto que lê esse número é
`adSpendForMonth()` em `src/server/services/ad-spend.ts`: para usar o valor sincronizado das contas de anúncio, troque ali
e devolva `source: "synced"`.

**Novos clientes** também é digitado: nem toda venda passa pelos leads. O formulário mostra ao lado quantos viraram
cliente em Leads, para conferir.

## Leads

- Etapas: Lead, MQL, SQL, Cliente e Perdido (com motivo). Avançar pulando etapas preenche as do meio com o mesmo
  horário, e esses saltos não entram no tempo médio. Voltar de etapa apaga as seguintes: foi correção, não conversão.
- Um contato por cliente: e-mail e telefone não se repetem (garantido no banco). O mesmo contato pode existir em dois
  clientes.
- CSV: `;`, `,` ou tabulação, com ou sem BOM, até 2.000 linhas e 1,5 MB. A conferência não grava nada. Na exportação,
  célula que começa com `=`, `+`, `-` ou `@` ganha um apóstrofo, para não virar fórmula na planilha.

## Receber leads de um site

Crie a página em **Leads, Páginas de destino, Nova página** e copie o código. O endereço aparece uma vez: no banco fica
só o hash. Se vazar ou se perder, gere outro; o antigo para na hora. É preciso ter `APP_URL` definido.

```
POST /api/publico/leads/<token>          lead
POST /api/publico/leads/<token>/visita   visita (sem corpo)
```

| Campo | Aceita também |
| --- | --- |
| `nome` | `name`, `full_name` |
| `email` | `e-mail` |
| `telefone` | `whatsapp`, `celular`, `phone` |
| `mensagem`, `campanha`, `consentimento` | `message`, `campaign`, `consent` |
| `utm_source`, `utm_medium`, `utm_campaign`, `utm_term`, `utm_content` | |
| `_redirect` | para onde voltar; só dentro do domínio da página |
| `_id` (ou cabeçalho `Idempotency-Key`) | chave do envio: repetir não duplica |

E-mail ou telefone é obrigatório. Outros campos são ignorados: quem envia não escolhe etapa, valor nem responsável.

Proteções: corpo de até 16 KB, em JSON ou formulário; 30 envios por minuto e 1.000 por dia por página; 20 por hora por
endereço de rede (só com `TRUST_PROXY=true`); campo armadilha `empresa_site`; CORS só para a origem da página. Pedido
sem `Origin` (servidor, ferramenta de formulário) é aceito: nesse caso o token é a proteção. A resposta é a mesma para
contato novo, repetido ou robô.

Limites conhecidos: a visita é contada pelo navegador, então bloqueadores e robôs mudam o número; um site com política
`no-referrer` envia `Origin: null` no formulário e é recusado.

## NPS

Dois tipos de link: **uma resposta** (para uma pessoa) e **coletivo anônimo** (uma por navegador). O coletivo contém
abuso casual, com 300 respostas por hora no link e 20 por endereço de rede, mas não garante uma resposta por pessoa.

## Privacidade (LGPD)

- A agência opera os dados em nome do cliente dela, que é quem deve ter a base legal para falar com a pessoa. O sistema
  guarda o texto aceito e a data, e a tela mostra "Sem registro" quando não há.
- Contato fica só na tabela `leads`. Histórico, auditoria, logs e webhooks levam ids, etapas e nomes de campos.
- Papel de leitura vê o contato mascarado, não vê observações e só busca por nome.
- **Anonimizar** apaga nome, contato, observações, autorização e motivo da perda; etapas, origem e valor ficam para as
  métricas. **Excluir** apaga tudo. As duas são da administração e não têm volta. Cópias de segurança antigas do banco
  ainda têm o dado até vencerem.
- Excluir o cliente apaga leads, páginas, números do mês e NPS.
- Retenção: `LEAD_RETENTION_MONTHS=24` anonimiza, na limpeza periódica, quem não virou cliente e está há 24 meses sem
  mudança. Vazio (padrão), nada é apagado sozinho. Defina o prazo com o encarregado de dados.

## Permissões

| Permissão | Quem |
| --- | --- |
| `leads.view`, `results.view` | todos, nos clientes que acessam |
| `leads.contact` (contato completo) | todos, menos leitura |
| `leads.manage`, `results.manage` | proprietário, administrador e criação |
| `leads.delete` (anonimizar, excluir lead ou resposta de NPS) | proprietário e administrador |

## Webhooks

`lead.created` e `lead.stage_changed`, com `leadId`, `clientId` e `landingPageId`. A importação de CSV não dispara.

## Termo do glossário em outra tela

```tsx
import { Termo } from "@/components/termo";

<Termo id="cac">CAC</Termo>
```

Os ids estão em `src/lib/glossary.ts`. Não use dentro de `<label>` nem de link: o termo é um botão.
