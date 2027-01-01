# Financeiro, propostas e concorrentes

## Financeiro

Em **Agência > Financeiro**, a administração vê quanto cada cliente paga, o que já entrou, as despesas e o que sobra. É
controle interno: o PRISMA não cobra o cliente, não emite nota e não recebe pagamento.

1. **Contratos.** Mensalidade, dia do vencimento, começo e fim. As cobranças deste mês e do próximo são criadas sozinhas.
   Dia 31 vira o último dia nos meses mais curtos.
2. **Recebimentos.** Escolha a data e clique em **Recebi**. Dá para desfazer. **Copiar lembrete** traz um texto pronto para
   mandar ao cliente.
3. **Cobrança avulsa.** Para o que passa da mensalidade, como um ensaio de fotos.
4. **Despesas.** Do cliente ou da agência, de um mês só ou repetidas. Remover uma despesa repetida vale do mês em diante;
   os meses anteriores não mudam.
5. **Custo de IA.** Vem de Custos, em dólar. Entra na sobra quando você informa a cotação, que não é atualizada sozinha.

Mudar o contrato muda só as mensalidades que ainda vão vencer. As pagas e as vencidas ficam como estavam.

A administração recebe um aviso três dias antes do vencimento e outro quando vence. O menu mostra quantas estão vencidas.
Só proprietários e administradores veem o financeiro, e o banco aplica a mesma regra.

Excluir um cliente apaga as cobranças dele. Para manter o histórico, arquive.

## Propostas

Em **Financeiro > Propostas**, a administração monta a proposta com o contrato junto.

1. Escolha um cliente ou escreva o nome de quem ainda não é. Liste os itens, cobrados por mês ou uma vez só.
2. Confira o prazo, o vencimento e as condições. **O texto do contrato é um modelo: peça a um advogado para revisar antes
   de usar.**
3. **Ver documento** abre a versão para imprimir ou salvar em PDF.
4. **Gerar link para o cliente** abre a proposta sem login. O cliente aceita com nome e CPF ou CNPJ, ou recusa com o
   motivo. Quem fez a proposta recebe o aviso.
5. Aceita, **Criar contrato** cadastra a mensalidade no Financeiro e a cobrança dos itens de uma vez só.

Depois de enviada, a proposta não muda. Para corrigir, use **Voltar para rascunho**: o link antigo deixa de valer. O aceite registra nome,
documento, data e endereço de rede. Não é assinatura com certificado digital.

## Concorrentes

Em **Divulgação > Concorrentes**, cadastre até 15 perfis por cliente. Uma vez por dia o PRISMA lê:

- seguidores e quanto mudaram no mês (aparece depois de uma semana de leituras);
- posts por semana e média de curtidas e comentários por post, nos últimos 30 dias;
- os dez posts com mais resposta nos últimos 90 dias, com link.

Com um cliente escolhido no filtro, a primeira linha mostra o ritmo dele, para comparar.

**De onde vem.** Da consulta oficial da Meta a perfis públicos ("Business Discovery"), feita com o Instagram do cliente
conectado na aba Redes ou, sem ele, com a conta da agência ([OPERATIONS.md](OPERATIONS.md), "Instagram: cores da marca pelo
@"). Nada é raspado do site. Contas pessoais, privadas ou com restrição de idade não aparecem.

**Anúncios.** A API da Biblioteca de Anúncios só entrega anúncios comerciais que circularam na União Europeia. Para os do
Brasil, o PRISMA abre a Biblioteca já com a busca pelo nome, e a equipe anota o que viu e quando saiu do ar.

## O que falta testar

O financeiro não depende de serviço externo. A leitura dos concorrentes foi testada **só contra respostas simuladas**. A
documentação da Meta pede um token de usuário, e o PRISMA guarda o token da Página: se a Meta recusar na primeira leitura
real, o motivo aparece na ficha do concorrente, e o caminho é configurar a conta da agência.
