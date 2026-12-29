# Campanhas da Meta

O PRISMA lê as campanhas de Facebook e Instagram dos clientes, mostra os números e diz, com regras fixas, quais estão boas, quais pedem atenção e quais estão ruins. **É só leitura**: nada é criado, pausado ou alterado na Meta. "Feito" e "Descartar" registram a decisão da equipe no PRISMA.

## Como conectar

1. **Chaves do app.** Em **Integrações**, salve o ID e a chave secreta do app da Meta no cartão Instagram e Facebook. É o mesmo app da publicação, com o mesmo endereço de retorno (`https://SEU-DOMINIO/api/conexoes/meta/retorno`). No painel da Meta, adicione ao app o caso de uso da **API de Marketing**.
2. **Conexão da agência.** No cartão **Meta Ads**, proprietário ou administrador escolhe um dos caminhos:
   - **Entrar com o Facebook**: o acesso vale cerca de 60 dias e depois pede um novo login.
   - **Token de usuário do sistema**: criado no Gerenciador de Negócios, sem vencimento. É o indicado para uso contínuo. Marque `ads_read` e `business_management` e dê ao usuário acesso às contas de anúncios.
3. **Conta de cada cliente.** Em **Clientes → cliente → Tráfego**, ligue a conta de anúncios. Os últimos 90 dias começam a ser lidos na hora, em segundo plano.
4. **Meta do cliente** (na mesma aba): resultado buscado, custo ou ROAS desejado e verba do mês. Sem meta, cada campanha é comparada com o histórico da própria conta.

### Revisão da Meta

| Contas | O que é preciso |
| --- | --- |
| Administradas no Gerenciador de Negócios da agência | Acesso padrão: funciona sem revisão |
| De terceiros | Revisão do app (App Review) com **acesso avançado** a `ads_read` |

O nível maior de consultas da API de Marketing (Full) só é liberado depois de 500 chamadas em 15 dias, com menos de 15% de erros. Até lá o limite é menor: a leitura espera e continua sozinha.

### Quem pode o quê

| Permissão | Papéis |
| --- | --- |
| Ver campanhas dos clientes a que tem acesso | todos |
| Ligar contas, definir metas, marcar recomendações, pedir explicação à IA | proprietário, administrador, criação |
| Conectar a agência à Meta | proprietário, administrador |

## Leitura dos números

- A primeira leitura traz 90 dias. As seguintes, uma por dia e por conta, releem os últimos 7, porque a Meta corrige números recentes. **Atualizar agora** antecipa a leitura, com intervalo mínimo de 15 minutos.
- A leitura diária é pedida por `enqueueDueAdsSyncs(now)` (`src/server/services/ads-sync.ts`), que precisa ser chamada de hora em hora pelo agendador. Ela enfileira cada conta uma vez por dia, a partir das 5h no fuso da conta.
- A leitura roda no worker em partes curtas e continua de onde parou se o limite da Meta for atingido ou o worker reiniciar.
- O dia de hoje nunca entra nas contas: ainda está incompleto. Dia sem número aparece vazio, sem linha ligando os vizinhos.
- Valores na moeda da conta. Contas de moedas diferentes não são somadas.
- CTR e CPC usam **cliques no link**. Alcance e frequência vêm prontos da Meta para 7, 14 e 28 dias e para o mês, porque alcance de dias diferentes não se soma; nos outros casos aparece "—".
- **CPL** é o nome do custo por resultado quando a campanha busca leads; nas demais, **CPA**. Campanhas de alcance contam mil impressões como um resultado.

## Como o veredito funciona

O cálculo é o mesmo toda vez, sem IA. Avalia os **últimos 7 dias completos** e segue esta ordem:

1. **Sem dados**: não houve gasto, ou não há meta nem histórico para comparar (mínimo de 3 resultados na conta nos 28 dias anteriores).
2. **Ruim**: gastou 2 vezes o custo de comparação ou mais e não teve nenhum resultado. Vale até durante o aprendizado.
3. **Sem dados**: a campanha está em fase de aprendizado, ou ainda tem menos de 3 resultados e gastou menos de 2 vezes o custo de comparação. A tela diz quanto falta.
4. Nos outros casos, compara o custo por resultado com a meta (ou com a média da conta nos 28 dias anteriores):

| Custo por resultado | Veredito |
| --- | --- |
| Até a referência | Boa |
| Até 30% acima | Atenção |
| Mais de 30% acima | Ruim |

Com meta de ROAS em campanhas de compra, a conta é a mesma, invertida.

Ajustes:

- Se só o último dia piora o quadro, o veredito fica um degrau mais leve: a Meta ainda pode atribuir conversões recentes.
- Uma campanha boa passa para atenção se o custo subiu 3 dias seguidos, ou se os resultados pararam nos últimos 2 dias.
- A meta só vale para campanhas que buscam o mesmo resultado, na mesma moeda. As outras são comparadas com o histórico da conta.

Cada motivo aparece com os números e as datas: CTR baixo, CPM em alta, criativo cansado (frequência subindo com CTR caindo), cliques que não viram resultado, anúncio recusado e ritmo da verba do mês. A recomendação sai desses motivos. Aumentos e reduções de verba ficam em até 20% por vez, para não reiniciar o aprendizado.

Todos os limites podem ser mudados por cliente em **Tráfego → Meta → Regras do veredito**.

### Explicação por IA (opcional)

**Explicar com IA** usa a skill `traffic.diagnosis` para escrever o diagnóstico em linguagem simples e propor ideias de criativo, que abrem a tela Criar já preenchida. A IA não muda o veredito. Respostas com números que não estão nos dados da campanha, ou com mudança de verba acima de 20%, são descartadas. Sem chave de IA, o resto do módulo funciona igual.

## Limites desta etapa

- Só Meta. Google Ads e TikTok Ads ficam para depois.
- Nada é escrito na Meta: pausar, mudar verba e criar anúncios são de outra etapa.
- Desligar uma conta apaga do PRISMA as campanhas, os números e os diagnósticos dela. Na Meta nada muda.
- Remover a conexão mantém os números já lidos, mas eles param de atualizar.

## O que foi testado

**Contra uma API simulada, nunca contra a Meta real**: login, token de usuário do sistema, lista de contas, paginação, relatórios assíncronos, limite de consultas, token vencido, conta grande demais e alcance por período. Os formatos seguem a documentação pública da API de Marketing v27.0. Confirme na primeira conexão real:

- os tipos de resultado de cada objetivo, conferindo leads, conversas e compras com o Gerenciador de Anúncios;
- o tempo da primeira leitura em contas com muitos anúncios;
- os dados da fase de aprendizado.

As regras do veredito têm testes unitários; o isolamento entre clientes, testes com PostgreSQL. Os dados de demonstração (`npm run seed:demo`) trazem três contas fictícias, identificadas na tela, que nunca são lidas da Meta.
