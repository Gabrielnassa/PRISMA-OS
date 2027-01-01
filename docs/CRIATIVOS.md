# Criativos de anúncio com IA

Em **Criativos**, a IA escreve variações de anúncio e cria a imagem e o vídeo de cada uma. O ponto de partida é uma
campanha lida da Meta (botão **Criar anúncios novos** na página dela) ou um pedido escrito pela equipe.

## Como funciona

1. **Variações.** De 1 a 5 por pedido. A IA recebe o perfil do cliente, o veredito, os sinais e a recomendação da
   campanha, os anúncios no ar com a avaliação de cada um e as abordagens já usadas. Cada variação traz a ideia que
   testa, texto principal, título, descrição, a cena da imagem e o movimento do vídeo.
2. **Números a conferir.** Preço, porcentagem ou quantidade que não está no perfil do cliente nem no pedido aparece num
   aviso, e aprovar pede confirmação.
3. **Imagem.** 4:5, 1:1 ou 9:16, com até três fotos do cliente como referência do produto. Cores, estilo fotográfico e
   elementos proibidos da marca entram no pedido.
4. **Vídeo.** Anima uma imagem 9:16 já pronta, com 5, 8 ou 12 segundos e som ambiente.
5. **Decisão.** Quem aprova conteúdo aprova; quem cria pode descartar. Um criativo decidido fecha para mudanças até ser
   reaberto.
6. **Uso.** Leve o criativo aprovado para a Meta por aqui (abaixo) ou copie os textos e baixe os arquivos.

Os arquivos ficam na biblioteca do cliente, com a etiqueta "feito com IA" e o modelo na origem.

## Sem IA

Em **Novos criativos > Escrever à mão**, a equipe escreve o anúncio. Na página do criativo, **Usar imagem da biblioteca**
aproveita uma foto ou arte do cliente. A aprovação e o envio para a Meta são os mesmos.

## Levar para a Meta

Na página do criativo aprovado, **Anúncio na Meta** cria o anúncio num conjunto que já existe.

1. Escolha um **anúncio modelo**. O novo entra no mesmo conjunto e copia dele a Página, o Instagram, o botão e o destino. O
   texto e a imagem ou o vídeo vêm do criativo. O endereço do site pode ser trocado.
2. Criação pede e a administração decide. Os pedidos ficam no criativo e no topo de **Campanhas**.
3. O anúncio entra **sempre pausado**. Para gastar, alguém precisa religá-lo em Campanhas.
4. Se a Meta não responder com clareza, o PRISMA procura o anúncio antes de tentar de novo, para não criar dois.

A conexão precisa de `ads_management` e de permissão para anunciar pela Página do modelo. Anúncios com catálogo, vários
cards ou post já publicado não servem de modelo. Campanha e conjunto novos continuam no Gerenciador de Anúncios.

## O que precisa estar conectado

| Parte | IA | Custo aproximado |
| --- | --- | --- |
| Textos | qualquer uma conectada (tarefa "Criativos de anúncio" em Integrações) | centavos por pedido |
| Imagem | Gemini (`gemini-nano-banana-3`) ou ChatGPT (`gpt-image-2.6-flare`) | US$ 0,05 cada |
| Vídeo | Gemini (`gemini-omni-1.2-flash`, 720p) | US$ 0,07 por segundo |

- O Google não oferece imagem nem vídeo no nível gratuito: a chave precisa de um projeto com cobrança ativa.
- A OpenAI pode pedir a verificação da organização antes de liberar o modelo de imagem.
- O custo real de cada geração vai para **Custos** e conta no teto mensal do cliente.
- Para entregar o vídeo, o Google guarda o pedido e o arquivo por um tempo na conta da chave. O pedido de imagem não fica guardado.
- As imagens e os vídeos do Google levam uma marca invisível de IA (SynthID).

## Falhas

- Limite de uso ou serviço fora do ar: a fila tenta de novo sozinha.
- Queda no meio da geração, demora excessiva ou arquivo inválido: não repete sozinho, porque a IA pode já ter cobrado. O
  criativo mostra o motivo e a equipe pede de novo.
- Recusa por política de uso: mude a cena descrita. O Google recusa, por exemplo, pessoas famosas.
- Até seis arquivos em geração ao mesmo tempo por cliente.

## Situação

Testado contra respostas simuladas, no formato da documentação oficial lida em 31/12/2026. **Falta testar com chaves
reais** do Gemini e da OpenAI: qualidade, tempo e custo medido. A criação de anúncio também **nunca foi feita numa conta real
da Meta**: no primeiro uso, confira o anúncio pausado no Gerenciador antes de religar.
