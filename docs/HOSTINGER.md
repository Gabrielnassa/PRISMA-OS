# PRISMA OS na Hostinger, sem VPS

O site roda no plano de hospedagem com Node.js da Hostinger. O banco e os arquivos ficam no Supabase, porque esse plano
não oferece PostgreSQL e troca a pasta do site a cada atualização. Quem prefere um servidor próprio usa o
kit para VPS (pasta `servidor/` do repositório).

**Tempo:** cerca de uma hora, mais a espera do domínio.

**O caminho mais simples está no próprio zip:** abra o `COMECE-AQUI.html` com dois cliques. Ele mostra o passo a passo, gera
o arquivo de configuração e dispensa terminal. As partes abaixo são a referência completa.

## Parte 1: Supabase

1. Crie uma conta em supabase.com e um projeto. Em **Region**, escolha **South America (São Paulo)**: não dá para trocar
   depois. Guarde a senha do banco.
2. Em **Connect**, copie o endereço do **Session pooler** (porta 5432). O "Direct connection" não serve: usa IPv6.
3. Em **Project Settings > API Keys**, copie a **chave secreta** (`sb_secret_...`).
4. Em **Database > Settings > SSL Configuration**, baixe o certificado. É opcional, mas recomendado: com ele, o PRISMA
   confere que está falando com o banco certo.
5. Em **Project Settings > Data API**, desligue a API de dados. O PRISMA não usa, e assim o banco fica com uma porta a
   menos.

O plano gratuito serve para testar: 500 MB de banco, 1 GB de arquivos de até 50 MB, sem backup, e o projeto pausa após
uma semana parado. Para clientes reais, use o Pro.

O gratuito também aceita só **dois projetos ativos por pessoa**, somando todas as organizações em que ela é dona ou
administradora. Se o Supabase recusar o terceiro, pause um dos outros, passe para o Pro ou crie o projeto na conta do
sócio.

## Parte 2: preparar

### Instalação nova (pelo zip)

1. Abra o `COMECE-AQUI.html`, que está dentro do zip, e preencha com os dados da parte 1 e o domínio. A página funciona
   sem internet: nada do que é digitado sai do computador.
2. Baixe o `variaveis.env`. Ele contém senhas: guarde uma cópia num gerenciador de senhas.
3. Copie da página o comando do Cron Job e o código do primeiro acesso. Os dois também ficam dentro do arquivo.

Quando o site liga pela primeira vez, ele usa `SUPABASE_ADMIN_URL` para criar os usuários do banco, as tabelas e a pasta
privada de arquivos. Depois do primeiro acesso, apague essa variável: o site não precisa mais dela.

### Levar os dados de uma instalação atual

Para copiar os clientes, as peças e os logins do Codespace, use o comando abaixo no Terminal dele, com o PRISMA atualizado.
Este passo não está no zip:

```
npm run hospedar
```

Ele pede os mesmos dados, prepara o banco e faz a cópia. Nada muda na instalação atual. No fim, a pasta `hospedagem/` tem
dois arquivos com senhas: `variaveis.env` (configuração do site) e `tarefa-agendada.txt` (comando do Cron Job). Passe os
dois por um canal seguro e apague depois do primeiro acesso.

## Parte 3: Hostinger

1. No hPanel, crie um site do tipo **Node.js** e escolha de onde vem o código:
   - **Enviar arquivos:** mande o `prisma-hostinger.zip` como está, sem descompactar.
   - **Importar repositório Git:** conecte o GitHub e selecione `PRISMA-OS`, branch `main`.
2. Nas configurações de build, confira:
   - **Framework:** Next.js
   - **Node.js:** 22.x
   - **Build:** `npm run build`; **saída:** `.next`
3. Em **Environment variables**, coloque todas as linhas de `variaveis.env`. O site lê essas variáveis no build e ao
   ligar.
4. Publique. Na primeira vez, o build leva alguns minutos.
5. Conecte o domínio e espere o HTTPS ficar ativo.
6. Em **Avançado > Cron Jobs**, crie uma tarefa personalizada com o comando da parte 2, no menor intervalo que o
   plano permitir (o ideal é a cada 5 minutos ou menos).

Para atualizar com o zip, envie o arquivo novo no mesmo site e publique. Pelo Git, com a atualização automática ligada, cada mudança aprovada no `main` vai para o ar sozinha. O banco é atualizado quando o
site liga.

## Parte 4: conferir

1. Abra o domínio. Se você copiou os dados, entre com o login de sempre. Numa instalação nova, aparece **Primeiro
   acesso**: use o código da linha `SETUP_CODE` de `variaveis.env`.
2. Em **Integrações > Saúde do sistema**, todos os itens devem estar **OK**, menos a IA enquanto não houver chave:

| Item | Se estiver em Atenção |
| --- | --- |
| Atualização do banco | O detalhe do erro aparece ali e em **Runtime Logs**, na Hostinger, na linha `startup.database` |
| Worker de tarefas | O Cron Job não está chamando o site. Confira o comando e o domínio |
| Armazenamento | Confira `SUPABASE_URL` e `SUPABASE_SECRET_KEY`, e se a pasta continua privada |
| Geração de artes | Os componentes de imagem não rodam nesse plano. Use o kit para VPS |

3. Só depois de tudo OK, apague `SUPABASE_ADMIN_URL` das variáveis (se existir), confira se `APP_SECRET_KEY` está num
   gerenciador de senhas e apague os arquivos com senhas. Se os dados vieram do Codespace, desligue-o.

## Parte 5: cópia dos arquivos

O backup do Supabase não inclui fotos e vídeos. Para ter uma segunda cópia, em outra empresa:

1. Crie um espaço de armazenamento no Cloudflare R2, no Backblaze B2 ou na Amazon S3. Deixe-o **privado**.
2. Crie uma chave de acesso que só leia, grave e apague nesse espaço.
3. Na Hostinger, preencha as variáveis e publique de novo:

| Variável | Valor |
| --- | --- |
| `BACKUP_S3_ENDPOINT` | Endereço do serviço. No R2, `https://ID-DA-CONTA.r2.cloudflarestorage.com` |
| `BACKUP_S3_REGION` | `auto` no R2; nos outros, a região do espaço |
| `BACKUP_S3_BUCKET` | Nome do espaço |
| `BACKUP_S3_KEY_ID` e `BACKUP_S3_SECRET` | A chave do passo 2 |

A primeira cópia começa na próxima chamada do Cron Job. O andamento aparece em **Integrações > Saúde do sistema > Cópia
dos arquivos**. Para trazer arquivos de volta, veja "Cópia dos arquivos" em `docs/OPERATIONS.md`, no repositório.

## Como funciona sem um programa sempre ligado

- O que você pede na tela (gerar um texto, publicar agora) começa na hora, dentro do próprio site.
- O que tem hora marcada (publicação agendada, leituras diárias, limpeza) sai quando o Cron Job chama. Com intervalo de 5
  minutos, uma publicação marcada para 10h00 sai até 10h05.
- Se o site reiniciar no meio de uma tarefa, ela é retomada em até 10 minutos.

## Backup

- **Banco:** o Supabase Pro faz backup diário e guarda 7 dias. O plano gratuito não faz.
- **Arquivos:** o backup do Supabase não inclui a pasta de arquivos. Configure a parte 5.
- **Chave `APP_SECRET_KEY`:** guarde fora da Hostinger. Sem ela, as chaves e conexões salvas em Integrações precisam ser
  refeitas.

## Senha ou celular perdido

Com o e-mail configurado em Integrações, use **Esqueci a senha** no login. Sem ele, ou sem o celular das duas etapas:

1. Nas variáveis de ambiente do site, crie `RECOVERY_CODE` com 20 caracteres ou mais e publique de novo.
2. Abra `https://SEU-DOMINIO/recuperar/codigo` e crie a senha nova.
3. Apague a variável e publique de novo. Cada código vale uma vez.

## Comandos do servidor

`npm run hospedar`, `npm run atividade` e `npm run acessos` rodam no Codespace, com os dados de `variaveis.env`. Não fazem
parte do zip. O site não precisa deles para funcionar.

## Saber quando o site cair

O PRISMA avisa quando uma parte dele falha, mas fora do ar ele não consegue avisar. Crie um monitor gratuito, por exemplo
no UptimeRobot, apontando para `https://SEU-DOMINIO/api/health`. O endereço responde `503` quando algo essencial falha.

## O que foi testado

A Hostinger monta sites Next.js com a saída "standalone" e roda só essa pasta
([documentação](https://docs.hostinger.com/node.js/overview-1/next)). Essa montagem foi reproduzida a partir do zip, e todos
os roteiros de navegador passaram nela, inclusive as tabelas criadas ao ligar e a geração das artes. Para repetir, no
repositório: `scripts/montar-zip.sh` e `scripts/montar-standalone.sh`.

O caminho inteiro foi testado num simulador: PostgreSQL 16 com administrador limitado, usuários no formato do pooler e a
API de arquivos do Supabase. A cópia, o primeiro acesso, o envio de imagens, o reinício do site e a tarefa agendada
passaram. Os testes de integração passam também no PostgreSQL 17, a versão dos projetos novos do Supabase. **Ainda não foi
testado numa conta real da Hostinger e do Supabase.** A saúde do sistema mostra o resultado na
primeira publicação.
