# PRISMA OS na Hostinger, sem VPS

O site roda no plano de hospedagem com Node.js da Hostinger. O banco e os arquivos ficam no Supabase, porque esse plano
não oferece PostgreSQL e troca a pasta do site a cada atualização. Quem prefere um servidor próprio usa o
[kit para VPS](../servidor/LEIA-ME.md).

**Tempo:** cerca de uma hora, mais a espera do domínio.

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

## Parte 2: preparar

No Terminal do Codespace, com o PRISMA atualizado:

```
npm run hospedar
```

Ele pede os dados da parte 1 e o domínio. Depois cria os usuários e as tabelas no banco, cria a pasta privada de arquivos
e, se você quiser, copia os clientes, as peças e os logins que já existem. Nada muda na instalação atual.

No fim, a pasta `hospedagem/` tem dois arquivos com senhas. Não envie a ninguém e apague depois de usar:

| Arquivo | Uso |
| --- | --- |
| `variaveis.env` | Configuração do site |
| `tarefa-agendada.txt` | Comando do Cron Job |

## Parte 3: Hostinger

1. No hPanel, crie um site do tipo **Node.js** e escolha **importar repositório Git**. Conecte o GitHub e selecione
   `PRISMA-OS`.
2. Nas configurações de build:
   - **Framework:** Next.js
   - **Branch:** `main`
   - **Node.js:** 22.x
3. Em **Environment variables**, coloque todas as linhas de `variaveis.env`. O site lê essas variáveis no build e ao
   ligar.
4. Publique. Na primeira vez, o build leva alguns minutos.
5. Conecte o domínio e espere o HTTPS ficar ativo.
6. Em **Avançado > Cron Jobs**, crie uma tarefa personalizada com o comando de `tarefa-agendada.txt`, no menor intervalo
   que o plano permitir (o ideal é a cada 5 minutos ou menos).

Com a atualização automática ligada, cada mudança aprovada no `main` vai para o ar sozinha. O banco é atualizado quando o
site liga.

## Parte 4: conferir

1. Abra o domínio. Se você copiou os dados, entre com o login de sempre. Numa instalação nova, aparece **Primeiro
   acesso**: use o código mostrado no fim da parte 2.
2. Em **Integrações > Saúde do sistema**, todos os itens devem estar **OK**, menos a IA enquanto não houver chave:

| Item | Se estiver em Atenção |
| --- | --- |
| Atualização do banco | Confira `MIGRATION_DATABASE_URL`. O detalhe do erro aparece ali |
| Worker de tarefas | O Cron Job não está chamando o site. Confira o comando e o domínio |
| Armazenamento | Confira `SUPABASE_URL` e `SUPABASE_SECRET_KEY`, e se a pasta continua privada |
| Geração de artes | Os componentes de imagem não rodam nesse plano. Use o kit para VPS |

3. Só depois de tudo OK, desligue o Codespace.

## Como funciona sem um programa sempre ligado

- O que você pede na tela (gerar um texto, publicar agora) começa na hora, dentro do próprio site.
- O que tem hora marcada (publicação agendada, leituras diárias, limpeza) sai quando o Cron Job chama. Com intervalo de 5
  minutos, uma publicação marcada para 10h00 sai até 10h05.
- Se o site reiniciar no meio de uma tarefa, ela é retomada em até 10 minutos.

## Backup

- **Banco:** o Supabase Pro faz backup diário e guarda 7 dias. O plano gratuito não faz.
- **Arquivos:** o backup do Supabase não inclui a pasta de arquivos.
- **Chave `APP_SECRET_KEY`:** guarde fora da Hostinger. Sem ela, as chaves e conexões salvas em Integrações precisam ser
  refeitas.

## O que foi testado

O caminho inteiro foi testado num simulador: PostgreSQL 16 com administrador limitado, usuários no formato do pooler e a
API de arquivos do Supabase. A cópia, o primeiro acesso, o envio de imagens, o reinício do site e a tarefa agendada
passaram. **Ainda não foi testado numa conta real da Hostinger e do Supabase.** A saúde do sistema mostra o resultado na
primeira publicação.
