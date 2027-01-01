# Segurança e proteção de dados

## Modelo de ameaça considerado

1. Usuário autenticado tentando acessar dados de outro cliente ou de outra agência.
2. Falha de programação que esqueça um filtro de organização/cliente numa consulta.
3. Conteúdo externo (briefings, documentos, perfis, URLs) tentando instruir a IA a executar ações.
4. Upload de arquivos maliciosos (tipo falso, SVG com script).
5. Roubo de sessão, força bruta de senha, CSRF.
6. Vazamento de segredos em código, logs ou respostas.

## Isolamento entre organizações e clientes

| Camada | Mecanismo |
| --- | --- |
| Serviços | Toda função recebe o `AuthContext`, filtra pela organização ativa e chama `requireClient` (inexistente e sem acesso são indistinguíveis: 404). |
| Banco — integridade | Chaves estrangeiras compostas `(client_id, organization_id)` impedem registros cruzados. |
| Banco — leitura e escrita | RLS em todas as tabelas. A aplicação usa um usuário que **não é dono das tabelas**; cada transação informa `app.user_id`. Sem usuário, nenhuma linha é visível. |
| Worker | Atua com o contexto do usuário que pediu a tarefa; se ele perdeu o acesso, a tarefa falha. |
| Verificação contínua | `/api/health` e a página Integrações alertam se a conexão da aplicação for dona das tabelas ou ignorar RLS. |

**Limite conhecido:** `app.system = 'on'` é usado em login, sessões, fila e scripts administrativos. O RLS protege contra erros de programação, não contra quem consiga executar SQL arbitrário com o usuário da aplicação (essa pessoa também poderia definir `app.user_id`). Todas as consultas usam parâmetros (`$1`), sem concatenação de entrada do usuário.

Testes: `tests/integration/isolation.test.ts` (organizações, membros sem atribuição, inserção cruzada recusada pelo banco, contexto vazio) e `tests/integration/content-flow.test.ts`.

## Autenticação e sessões

- Senhas com **scrypt** (N=2¹⁵, r=8, p=1, sal aleatório) e comparação em tempo constante; e-mail inexistente consome o mesmo tempo (hash fictício).
- Conta principal: **opcional e desligada numa agência nova**; só o servidor liga (`npm run atividade -- --email LOGIN`) ou desliga (`-- --desligar`). Sem ela, ninguém vê a atividade dos outros, e pessoas proprietárias têm o mesmo poder entre si. O registro das ações continua sendo gravado. Ligada (`organizations.principal_user_id`), só ela vê a página Atividade e o último acesso das outras pessoas; o banco aplica a mesma regra em `audit_logs` (as demais veem o que elas próprias fizeram e a trilha das peças dos clientes que acessam). Outra pessoa proprietária não altera, não desativa e não redefine a senha dela. Com ela ligada, Configurações avisa a equipe.
- **Duas etapas** (opcional, por pessoa, em Configurações): código de 6 dígitos do aplicativo autenticador (TOTP, RFC 6238). A chave fica criptografada no banco; cada código vale uma vez. Oito códigos de reserva, guardados só como hash. Só a senha não abre sessão: ela abre um desafio curto, com limite de tentativas. Uma pessoa administradora desliga as duas etapas de quem perdeu o celular (menos as da conta principal, só pelo servidor), e isso fica na auditoria.
- **Senha esquecida pelo e-mail** (`/recuperar`): link de 256 bits, guardado só como hash, vale 1 hora e uma vez; um pedido novo invalida o anterior. A resposta é a mesma para e-mail com ou sem conta, e o envio acontece depois dela. O link só sai se o SMTP foi salvo por quem já poderia redefinir aquela conta, para que trocar o servidor de e-mail não sirva para tomar a conta de alguém acima. As duas etapas continuam valendo, e as sessões abertas são encerradas.
- **Código do servidor** (`/recuperar/codigo`): só funciona com `RECOVERY_CODE` (20 caracteres ou mais) definido na hospedagem. Cada valor vale uma vez, as tentativas são limitadas e o uso fica na auditoria. É a única forma, pela tela, de desligar as duas etapas sem entrar.
- Trocar o próprio login ou senha pede a senha atual, encerra as outras sessões e fica registrado.
- Assistentes por MCP (`/api/mcp`): OAuth com PKCE, login da própria pessoa, acesso de 1 hora com renovação trocada a cada uso, só o hash no banco, retorno só para endereços conhecidos (`MCP_REDIRECT_HOSTS` amplia). As ferramentas usam os mesmos serviços das telas, com o papel da pessoa; nenhuma aprova, publica, apaga ou muda verba.
- Política mínima: 10 caracteres com letras e números. Usuários convidados recebem senha temporária que **expira em 7 dias** e cuja troca é **obrigatória**: enquanto não for trocada, todas as páginas levam a `/trocar-senha` e as rotas de API respondem 403.
- Sessão: token de 256 bits; só o SHA-256 é guardado. Cookie `httpOnly`, `SameSite=Lax`, `Secure` em produção, expiração configurável (`SESSION_TTL_HOURS`).
- Troca de senha e redefinição revogam as outras sessões. A desativação de um membro vale **só para a organização** que a fez (`memberships.deactivated_at`) e revoga apenas as sessões abertas nessa organização; um administrador não consegue bloquear a conta de alguém em outra agência.
- Convidar um e-mail já cadastrado não vincula a conta existente nem revela se ela existe; o vínculo é feito pelo operador da plataforma (`npm run member:add`).
- **Limite de tentativas**: 5 falhas por e-mail ou 30 por IP em 15 minutos bloqueiam novas tentativas; tentativas simultâneas para o mesmo e-mail são serializadas (não é possível contornar o limite em paralelo). O IP vem de `X-Forwarded-For` (último valor, acrescentado pelo proxy) somente com `TRUST_PROXY=true`; sem IP confiável, vale um limite global para "IP desconhecido".
- Redirecionamento após o login só para caminhos internos da aplicação (barras invertidas, caracteres de controle e outras origens são recusados).

## Autorização

Matriz em `src/server/authz/permissions.ts`, verificada **no servidor** em cada ação (a interface apenas reflete as permissões):

| Papel | Pode |
| --- | --- |
| Proprietário | Tudo, inclusive gerenciar proprietários |
| Administrador | Clientes, usuários (exceto proprietários), custos, integrações, todos os clientes |
| Criação | Criar e editar conteúdos, marca, memória e arquivos dos clientes atribuídos |
| Aprovador | Comentar, aprovar e reprovar nos clientes atribuídos |
| Leitura | Consultar e exportar nos clientes atribuídos |

A organização pode exigir que o aprovador seja diferente de quem enviou (Configurações).

## Ações sensíveis e aprovação humana

- Nada é publicado sem versão aprovada e confirmação de uma pessoa. Mudança em campanha e anúncio novo na Meta exigem aprovação da administração, e anúncio novo entra sempre pausado.
- Aprovação amarrada ao hash canônico da versão; qualquer edição exige nova aprovação.
- Gerações de IA respeitam o teto mensal por cliente (interrupção configurável); execuções atendidas por modelo sem tarifa entram no teto por estimativa.
- Chamadas de IA repetidas com a mesma chave não são cobradas duas vezes (reaproveitamento ou "já em execução"); chamadas interativas têm limite por pessoa por minuto.
- Exclusões e arquivamentos pedem confirmação explícita na interface. Excluir de vez (peças e clientes) é só para proprietário e administrador; excluir um cliente exige digitar o nome dele, conferido também no servidor.
- Versões e auditoria são imutáveis no banco: a exclusão definitiva liga `app.allow_purge` só dentro da transação que apaga, depois de verificar papel, acesso e o que está em geração.
- Auditoria somente inserção (`audit_logs`, gatilho bloqueia UPDATE/DELETE).

## CSRF e cabeçalhos

- Server Actions: verificação de origem do próprio Next.js.
- Route Handlers que alteram estado (`/api/media`, `/api/contents/:id/preview`) exigem cabeçalho `Origin` igual ao host da aplicação ou `APP_URL`.
- Cabeçalhos globais: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`.

## Arquivos

- Permissão verificada **antes** de ler o corpo do envio; `Content-Length` obrigatório e limitado.
- Tipo detectado pelos **bytes iniciais** (PNG, JPEG, GIF, SVG, PDF, MP4, MOV); extensão e Content-Type do navegador são ignorados. WebP é recusado com mensagem clara porque o renderizador das peças não o decodifica (a foto sumiria do PNG exportado).
- SVG com `<script>`, manipuladores `on*`, `javascript:`, `foreignObject`, `iframe`/`embed`/`object` ou referências externas é recusado; SVGs aceitos são servidos com CSP `sandbox`.
- Limite de tamanho (`MAX_UPLOAD_MB`) e de dimensões (12.000 px).
- Chaves de armazenamento geradas pelo servidor e validadas contra *path traversal*; download somente por rota autenticada com RLS.
- Sugestão de cores pelo Instagram: a consulta vai só à Graph API da Meta, com o @ validado (letras, números, ponto e sublinhado); as imagens só são baixadas por `https` dos domínios da Meta (`fbcdn.net`, `cdninstagram.com`), inclusive após redirecionamento, com tipo (PNG, JPEG, GIF), tamanho (5 MB) e tempo limitados. A leitura de cores roda no servidor, sobre a imagem reduzida, sem guardar nada além do que a pessoa salvar.

## Injeção de prompt (seção 20)

- Tudo que vem de usuários — perfil, memória, contexto global, briefing, título da pauta, títulos recentes e a peça enviada para revisão — vai para a IA dentro de blocos delimitados (`<contexto_do_cliente>`, `<memoria_do_cliente>`, `<briefing>`, `<pauta>`, `<titulos_recentes>`, `<peca_para_revisao>`…), todos declarados nas regras como **dados**, nunca instruções.
- Sequências que pareçam marcação dentro desses dados (ex.: `</briefing>`) são neutralizadas antes do envio, para que nenhum texto feche um bloco e "fale" como instrução.
- As skills **não têm ferramentas**: a IA só devolve dados estruturados validados por esquema. Nenhum conteúdo externo pode disparar publicação, gasto ou alteração de permissões.
- A saída passa por validação de esquema, limites de campo e pelo controle de qualidade antes de chegar ao usuário.

## Segredos

- Somente variáveis de ambiente (`.env` fora do Git; `.env.example` sem valores reais).
- As chaves das IAs nunca chegam ao navegador: a interface mostra se há conexão e, para a administração, o final da chave. As salvas em Integrações ficam em `ai_keys`, seladas com `APP_SECRET_KEY` e amarradas à organização e à IA (copiada para outra linha, não abre); a RLS só as mostra à administração. Os endereços das APIs são fixos no código. ChatGPT, Gemini e Muse recebem `store: false`.
- A chave da conta de serviço do Google (`GOOGLE_SERVICE_ACCOUNT_JSON`) fica só no servidor; o acesso ao Drive é somente leitura e limitado às pastas compartilhadas com a conta de serviço.
- O token da Meta (`META_ACCESS_TOKEN`) também fica só no servidor e vai no cabeçalho `Authorization`, nunca na URL (que pode parar em logs).
- Campanhas: o token da conexão com a Meta fica criptografado no banco com `APP_SECRET_KEY`, nunca volta para a tela nem para os registros, e o app pede só permissões de leitura. À IA vão apenas os números e os textos dos anúncios da campanha, marcados como dados.
- Erros inesperados são registrados no servidor e o usuário recebe mensagem genérica.

## LGPD

- Dados pessoais armazenados: nome e e-mail de usuários, IP e user-agent de sessões e tentativas de login (o e-mail das tentativas é guardado como hash), contatos/responsáveis informados no perfil do cliente.
- Leads dos clientes (nome, e-mail, telefone, observações e autorização de contato): só na tabela `leads`, com isolamento por cliente; mascarados para o papel de leitura; fora de logs, auditoria e webhooks. Anonimização, exclusão e retenção em [FUNIL.md](FUNIL.md#privacidade-lgpd).
- Endereços públicos novos (`/api/publico/leads/<token>`, `/nps/<token>`): só o hash do token fica no banco, com limite de uso por endereço, corpo limitado e CORS restrito à origem da página.
- Finalidade: autenticação, auditoria e operação dos serviços contratados pela agência.
- Exclusão: memórias, arquivos, peças e o cliente inteiro são excluíveis pela interface (cliente e peças: proprietário e administrador). Excluir o cliente apaga perfil, memória, arquivos (também do armazenamento), peças, tarefas e skills exclusivas. Ficam os custos de IA, sem o texto gerado, e a auditoria somente inserção; a remoção da auditoria de um cliente excluído é um procedimento administrativo ([OPERATIONS.md](OPERATIONS.md)).
- Recomenda-se definir a política de retenção de `login_attempts`, `sessions` e `audit_logs` com o encarregado (DPO) da agência.
- Provedor de IA: o contexto do cliente é enviado à API da IA escolhida para a tarefa e, se ela cair, à reserva. No plano gratuito do Gemini, o Google usa e pode ler esse conteúdo: use chave com cobrança ativada. Verifique os termos de retenção de dados da conta antes de usar dados sensíveis.

## Dependências

`npm audit` reporta `braces` (ReDoS) via `eslint-config-next`, ferramenta **apenas de desenvolvimento**, sem correção publicada no momento. O `fflate` usado pelo Satori foi fixado em 0.8.3 (corrige GHSA-px8p-9vwx-vf98) via `overrides`.
