# Campanhas: Meta Ads, Google Ads e TikTok Ads

O PRISMA lê as campanhas dos clientes nas três plataformas, mostra os números e diz, com regras fixas, quais estão boas, quais pedem atenção e quais estão ruins. Nas campanhas da Meta, também pausa, religa e muda a verba diária, **sempre com a aprovação de uma pessoa da administração**. "Feito" e "Descartar" só registram a decisão da equipe no PRISMA.

## Como conectar a Meta

1. **Chaves do app.** Em **Integrações**, salve o ID e a chave secreta do app da Meta no cartão Instagram e Facebook. É o mesmo app da publicação, com o mesmo endereço de retorno (`https://SEU-DOMINIO/api/conexoes/meta/retorno`). No painel da Meta, adicione ao app o caso de uso da **API de Marketing**.
2. **Conexão da agência.** No cartão **Meta Ads**, proprietário ou administrador escolhe um dos caminhos:
   - **Entrar com o Facebook**: o acesso vale cerca de 60 dias e depois pede um novo login.
   - **Token de usuário do sistema**: criado no Gerenciador de Negócios, sem vencimento. É o indicado para uso contínuo. Marque `ads_read` e `business_management` e dê ao usuário acesso às contas de anúncios. Para mudar campanhas pelo PRISMA, marque também `ads_management`.
3. **Conta de cada cliente.** Em **Clientes → cliente → Tráfego**, ligue a conta de anúncios. Os últimos 90 dias começam a ser lidos na hora, em segundo plano.
4. **Meta do cliente** (na mesma aba): resultado buscado, custo ou ROAS desejado e verba do mês. Sem meta, cada campanha é comparada com o histórico da própria conta.

### Revisão da Meta

| Contas | O que é preciso |
| --- | --- |
| Administradas no Gerenciador de Negócios da agência | Acesso padrão: funciona sem revisão |
| De terceiros | Revisão do app (App Review) com **acesso avançado** a `ads_read` (e a `ads_management`, para mudar campanhas) |

O nível maior de consultas da API de Marketing (Full) só é liberado depois de 500 chamadas em 15 dias, com menos de 15% de erros. Até lá o limite é menor: a leitura espera e continua sozinha.

## Como conectar o Google Ads

Só leitura. O login pede a permissão do Google Ads, que o Google só oferece completa, mas o PRISMA não tem nenhum código que altere campanhas do Google.

1. No Google Cloud, use o mesmo projeto das chaves do YouTube e ative a **Google Ads API**. Não existe mais token de desenvolvedor (o Google acabou com ele em setembro de 2026): o acesso é do projeto.
2. Na página da API, confira o **nível de acesso**. Se estiver só para contas de teste, peça o acesso às contas reais. O nível inicial permite 2.880 consultas por dia; o seguinte, 15.000.
3. Na tela de consentimento, inclua o escopo `https://www.googleapis.com/auth/adwords` e **publique o app**. Enquanto ele estiver em teste, o Google derruba o acesso a cada 7 dias.
4. Em **Integrações → Google Ads**, entre com a conta Google que acessa a conta de administrador (MCC) ou as contas dos clientes. O endereço de retorno é o mesmo do YouTube (`/api/conexoes/google/retorno`).
5. Ligue a conta em **Clientes → cliente → Tráfego**.

## Como conectar o TikTok Ads

Só leitura, com um app próprio do **TikTok for Business**, diferente do app que publica vídeos.

1. Em business-api.tiktok.com, crie um app com permissões de leitura (contas, anúncios, relatórios e dados de quem entrou) e o endereço de retorno `https://SEU-DOMINIO/api/conexoes/tiktok_ads/retorno`. Envie para análise.
2. Aprovado, salve o App ID e o Secret em **Integrações → TikTok Ads** e entre com a conta que acessa as contas de anúncios.
3. Ligue a conta em **Clientes → cliente → Tráfego**. O acesso não vence, mas pode ser removido no TikTok.

### O que muda em cada plataforma

| | Meta | Google | TikTok |
| --- | --- | --- | --- |
| Resultado da campanha | otimização do conjunto | categoria de conversão mais frequente em 30 dias; sem conversão, a estratégia de lances | otimização do grupo; o número é o "Result" do próprio TikTok |
| Dias relidos a cada leitura | 7 | 30, porque a conversão conta no dia do clique | 7 |
| Alcance e frequência | sim | o Google não informa | sim |
| Só nesta plataforma | mudar campanhas pelo PRISMA | presença nas buscas e termos buscados | |
| Visualização de vídeo | ThruPlay | TrueView | 6 segundos |

**Pesquisa do Google.** A página da campanha mostra em quantas das buscas possíveis o anúncio apareceu, quanto perdeu por verba e quanto por classificação, e os termos que as pessoas digitaram nos últimos 30 dias, com o gasto que não trouxe conversão. Dois motivos entram no veredito: **Verba limita as buscas** (10% ou mais perdidos por verba; numa campanha boa, a recomendação passa a ser aumentar a verba) e **Perde a disputa nas buscas** (40% ou mais perdidos por classificação). Em Performance Max o Google não entrega os termos do mesmo jeito, então a lista não aparece.

### Quem pode o quê

| Permissão | Papéis |
| --- | --- |
| Ver campanhas dos clientes a que tem acesso | todos |
| Ligar contas, definir metas, marcar recomendações, pedir explicação à IA | proprietário, administrador, criação |
| Pedir mudança em campanha | proprietário, administrador, criação |
| Aprovar e aplicar mudança em campanha | proprietário, administrador |
| Conectar a agência às plataformas | proprietário, administrador |

## Leitura dos números

- A primeira leitura traz 90 dias. As seguintes, uma por dia e por conta, releem os últimos 7 (30 no Google), porque as plataformas corrigem números recentes. **Atualizar agora** antecipa a leitura, com intervalo mínimo de 15 minutos.
- A leitura diária é pedida por `enqueueDueAdsSyncs(now)` (`src/server/services/ads-sync.ts`), que precisa ser chamada de hora em hora pelo agendador. Ela enfileira cada conta uma vez por dia, a partir das 5h no fuso da conta.
- A leitura roda no worker em partes curtas e continua de onde parou se o limite da plataforma for atingido ou o worker reiniciar.
- O dia de hoje nunca entra nas contas: ainda está incompleto. Dia sem número aparece vazio, sem linha ligando os vizinhos.
- Valores na moeda da conta. Contas de moedas diferentes não são somadas.
- CTR e CPC usam **cliques no link**. Alcance e frequência vêm prontos da plataforma para 7, 14 e 28 dias e para o mês, porque alcance de dias diferentes não se soma; nos outros casos aparece "—".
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

- Se só o último dia piora o quadro, o veredito fica um degrau mais leve: a plataforma ainda pode atribuir conversões recentes.
- Uma campanha boa passa para atenção se o custo subiu 3 dias seguidos, ou se os resultados pararam nos últimos 2 dias.
- A meta só vale para campanhas que buscam o mesmo resultado, na mesma moeda. As outras são comparadas com o histórico da conta.

Cada motivo aparece com os números e as datas: CTR baixo, CPM em alta, criativo cansado (frequência subindo com CTR caindo), cliques que não viram resultado, anúncio recusado e ritmo da verba do mês. A recomendação sai desses motivos. Aumentos e reduções de verba ficam em até 20% por vez, para não reiniciar o aprendizado.

Todos os limites podem ser mudados por cliente em **Tráfego → Meta → Regras do veredito**.

### Explicação por IA (opcional)

**Explicar com IA** usa a skill `traffic.diagnosis` para escrever o diagnóstico em linguagem simples e propor ideias de criativo, que abrem a tela Criar já preenchida. A IA não muda o veredito. Respostas com números que não estão nos dados da campanha, ou com mudança de verba acima de 20%, são descartadas. Sem chave de IA, o resto do módulo funciona igual.

## Mudar campanhas pelo PRISMA

Na página da campanha, **Mudar na Meta** pausa, religa ou muda a verba diária da campanha, de um conjunto ou de um anúncio. A conexão precisa da permissão `ads_management`: em **Integrações → Meta Ads**, use **Entrar e permitir mudanças** ou um token com essa permissão. Sem ela, tudo continua só leitura.

1. Criação pede e a administração recebe o aviso. Os pedidos ficam no topo de **Campanhas**. Quem administra pode aplicar direto, com confirmação.
2. Na aprovação, o PRISMA lê a campanha de novo. Se ela mudou desde o pedido, nada é feito.
3. A mudança é enviada uma vez e conferida com outra leitura.
4. Se a Meta não responder com clareza, a mudança fica **A conferir**. O botão **Conferir na Meta** só pergunta como ficou; nunca envia de novo.
5. A lista mostra o gasto, os resultados e o custo por dia nos 7 dias antes e nos dias completos depois. É uma comparação simples: outras mudanças do período também contam.

Limites: até 20% de verba por vez, uma mudança de verba por dia em cada item, e só verba diária (verba total se muda no Gerenciador). Pedido, decisão e resultado ficam em Atividade.

## Limites desta etapa

- Google Ads e TikTok Ads são só leitura. Pausar ou mudar verba, só na Meta.
- Campanha e conjunto novos continuam no gerenciador de cada plataforma. Na Meta, dá para criar um anúncio num conjunto que já existe, pausado, a partir de um criativo aprovado ([CRIATIVOS.md](CRIATIVOS.md), "Levar para a Meta").
- Desligar uma conta apaga do PRISMA as campanhas, os números e os diagnósticos dela. Na plataforma nada muda.
- Remover a conexão mantém os números já lidos, mas eles param de atualizar.

## O que foi testado

**Contra APIs simuladas, nunca contra contas reais** da Meta, do Google ou do TikTok: login, token de usuário do sistema, lista de contas, paginação, relatórios assíncronos, limite de consultas, token vencido, conta grande demais, alcance por período e mudanças de situação e de verba. Os formatos seguem a documentação pública da API de Marketing v27.0, da Google Ads API v26 e da API do TikTok for Business v1.3. Confirme na primeira conexão real:

- os tipos de resultado de cada objetivo, conferindo leads, conversas e compras com o Gerenciador de Anúncios;
- o tempo da primeira leitura em contas com muitos anúncios;
- os dados da fase de aprendizado;
- a primeira pausa e a primeira mudança de verba, numa campanha pequena, conferindo no Gerenciador.

As regras do veredito têm testes unitários; o isolamento entre clientes, testes com PostgreSQL. Os dados de demonstração (`npm run seed:demo`) trazem cinco contas fictícias, identificadas na tela, que nunca são lidas das plataformas.
