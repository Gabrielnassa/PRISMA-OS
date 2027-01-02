import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { requireAuth } from "@/server/auth/next";
import { healthChecks } from "@/server/services/health";
import { instagramStatus } from "@/server/integrations/instagram";
import { driveStatus } from "@/server/integrations/google-drive";
import { can } from "@/server/authz/permissions";
import { secretsConfigured } from "@/server/crypto/secrets";
import { APP_PROVIDER_INFO, listAppStatus, type AppProvider, type AppStatus } from "@/server/services/integration-apps";
import { publicUrlProblem } from "@/server/services/publications";
import { getSmtpStatus } from "@/server/services/email";
import { listWebhooks, WEBHOOK_EVENT_LABELS, WEBHOOK_EVENTS } from "@/server/services/webhooks";
import { Alert, Badge, Card, CardHeader, Dot, PageHeader, SectionTitle, cx, formatDateTime } from "@/components/ui";
import { CopyButton } from "@/components/copy-button";
import { InlineAction } from "@/components/inline-action";
import { AiSection } from "./ai-section";
import { AppKeysForm, SmtpForm, SmtpTestButton, WebhookForm } from "./forms";
import { AdsConnections } from "./ads-card";
import { SeoConnection } from "./seo-card";
import { removeAppAction, removeSmtpAction, webhookOpAction } from "./actions";

export const metadata: Metadata = { title: "Integrações" };

const code = (t: string) => <code className="rounded-sm bg-surface-2 px-1 font-mono text-sm text-fg">{t}</code>;

const APP_STEPS: Record<AppProvider, ReactNode[]> = {
  meta: [
    <>
      Em developers.facebook.com, crie um app do tipo Empresa com os produtos Login do Facebook para Empresas e API do
      Instagram.
    </>,
    <>
      Em Login do Facebook, Configurações, cole o endereço de retorno abaixo em URIs de redirecionamento do OAuth
      válidos.
    </>,
    <>Em Configurações, Básico, copie o ID do app e a Chave secreta do app e salve aqui.</>,
    <>
      Peça a revisão das permissões {code("pages_manage_posts")}, {code("instagram_content_publish")},{" "}
      {code("pages_read_engagement")}, {code("pages_show_list")}, {code("instagram_basic")},{" "}
      {code("instagram_manage_insights")} e {code("business_management")}. Até a aprovação, só conectam as contas com
      papel no app.
    </>,
  ],
  tiktok: [
    <>Em developers.tiktok.com, crie um app com Login Kit e Content Posting API (ative o Direct Post).</>,
    <>Em Login Kit, cadastre o endereço de retorno abaixo como Redirect URI.</>,
    <>Em URL properties, verifique o domínio do sistema: a TikTok só baixa fotos de domínios verificados.</>,
    <>
      Copie o Client key e o Client secret. Até a auditoria da TikTok, os posts saem privados (só o dono da conta vê).
    </>,
  ],
  google: [
    <>No Google Cloud (console.cloud.google.com), crie um projeto e ative a YouTube Data API v3.</>,
    <>
      Configure a tela de consentimento OAuth (Externo) e, enquanto o app estiver em teste, adicione as contas Google
      dos clientes como testadoras.
    </>,
    <>Em Credenciais, crie um ID do cliente OAuth do tipo Aplicativo da Web com o endereço de retorno abaixo.</>,
    <>Copie o ID do cliente e a chave secreta. Até a auditoria da API do YouTube, os vídeos sobem como privados.</>,
    <>
      Para ler campanhas, ative também a Google Ads API no mesmo projeto e inclua o escopo {code("adwords")} na tela de
      consentimento.
    </>,
    <>Para SEO, ative a Search Console API e inclua o escopo {code("webmasters.readonly")}.</>,
  ],
  tiktok_ads: [
    <>
      Em business-api.tiktok.com, entre com a conta do TikTok for Business da agência e crie um app em My Apps. É outro
      app, diferente do que publica vídeos.
    </>,
    <>Em Advertiser redirect URL, cole o endereço de retorno abaixo.</>,
    <>
      Em Scope of permission, marque só leitura: Ad Account Management, Ads Management, Reporting e TikTok User Info.
    </>,
    <>Envie o app para análise. Aprovado, copie o App ID e o Secret e salve aqui.</>,
  ],
};

function StatusBadge({ ok }: { ok: boolean }) {
  return ok ? <Badge tone="success">Conectado</Badge> : <Badge>Não conectado</Badge>;
}

function AppCard({ s, canManage }: { s: AppStatus; canManage: boolean }) {
  const info = APP_PROVIDER_INFO[s.provider];
  return (
    <Card className="flex h-full flex-col">
      <div className="border-b border-line px-5 pt-4 pb-3.5">
        <h3 className="text-md font-semibold text-fg">{info.networks}</h3>
        <div className="mt-1 flex items-center gap-2 text-base text-muted">
          <span>{info.app}</span>
          <span aria-hidden>·</span>
          <Dot tone={s.configured ? "success" : "neutral"} className="text-base">
            {s.configured ? "Chaves salvas" : "Não conectado"}
          </Dot>
        </div>
      </div>
      <AppBody s={s} canManage={canManage} className="flex-1 p-5" />
    </Card>
  );
}

/** Chaves, endereço de retorno e passo a passo do app de uma plataforma. */
function AppBody({ s, canManage, className }: { s: AppStatus; canManage: boolean; className?: string }) {
  const info = APP_PROVIDER_INFO[s.provider];
  return (
    <div className={cx("flex flex-col gap-5 text-base", className)}>
      {s.source === "env" ? (
        <p className="text-muted">
          Chaves definidas na configuração do servidor ({code(info.env[0])}). App {code(s.publicId ?? "")}.
        </p>
      ) : canManage ? (
        <AppKeysForm
          provider={s.provider}
          publicLabel={info.publicLabel}
          secretLabel={info.secretLabel}
          publicId={s.publicId}
          secretHint={s.secretHint}
        />
      ) : null}
      {s.redirectUri ? (
        <div className="flex flex-col gap-1.5">
          <div className="text-base font-medium text-fg">Endereço de retorno do login</div>
          <code className="rounded-md bg-bg px-3 py-2 font-mono text-sm leading-relaxed break-all text-fg ring-1 ring-line select-all">
            {s.redirectUri}
          </code>
          <div>
            <CopyButton text={s.redirectUri} />
          </div>
        </div>
      ) : null}
      <div className="mt-auto flex flex-col gap-3 border-t border-line pt-4">
        <details className="group">
          <summary className="cursor-pointer text-base text-accent hover:underline">Como criar o app</summary>
          <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-base leading-relaxed text-muted">
            {APP_STEPS[s.provider].map((step, i) => (
              <li key={i}>{step}</li>
            ))}
          </ol>
        </details>
        {canManage && s.source === "saved" ? (
          <InlineAction
            action={removeAppAction}
            fields={{ provider: s.provider }}
            label="Remover chaves"
            tone="danger"
            confirmMessage={
              s.provider === "tiktok_ads"
                ? "Remover as chaves do TikTok Ads? As campanhas do TikTok param de atualizar; os números já lidos ficam."
                : `Remover as chaves da ${info.label}? As contas já conectadas param de renovar o acesso e as publicações agendadas nessa plataforma vão falhar.`
            }
          />
        ) : null}
      </div>
    </div>
  );
}

export default async function IntegrationsPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; erro?: string }>;
}) {
  const auth = await requireAuth();
  const { ok, erro } = await searchParams;
  const canManage = can(auth.role, "integrations.manage");
  // Pasta do servidor, versão do banco e variáveis: só para quem administra.
  const checks = canManage ? (await healthChecks(auth.organizationId)).checks : [];
  const instagram = instagramStatus();
  const drive = driveStatus();
  const [apps, smtp, webhooks] = canManage
    ? await Promise.all([listAppStatus(auth), getSmtpStatus(auth), listWebhooks(auth)])
    : [null, null, null];
  const urlProblem = publicUrlProblem();
  const vault = secretsConfigured();
  const tiktokAds = apps?.find((s) => s.provider === "tiktok_ads");
  return (
    <>
      <PageHeader title="Integrações" description="IAs, redes sociais, e-mail e avisos automáticos" />

      {ok || erro ? (
        <div className="mb-6">
          <Alert tone={erro ? "danger" : "success"}>{erro ?? ok}</Alert>
        </div>
      ) : null}
      {!vault && canManage ? (
        <div className="mb-6">
          <Alert tone="danger" title="Falta a chave de criptografia do servidor">
            As chaves das IAs e dos apps, as conexões dos clientes e a senha do e-mail ficam criptografadas com{" "}
            {code("APP_SECRET_KEY")}. Defina esse valor (32 caracteres aleatórios ou mais; gere com{" "}
            {code("openssl rand -base64 32")}) na configuração do servidor e reinicie. Os scripts de instalação já fazem
            isso sozinhos.
          </Alert>
        </div>
      ) : null}
      {urlProblem && canManage ? (
        <div className="mb-6">
          <Alert tone="info" title="Publicação no Instagram e no TikTok">
            {urlProblem} Facebook e YouTube recebem o arquivo direto e funcionam assim que as contas forem conectadas.
          </Alert>
        </div>
      ) : null}

      <AiSection auth={auth} />

      <SectionTitle className="mt-10">Assistentes (MCP)</SectionTitle>
      <p className="max-w-3xl text-base text-muted">
        Converse com o Prisma dentro do Claude: clientes, peças, calendário e publicações, com o acesso de quem
        conectou.{" "}
        <Link href="/integracoes/assistentes" className="text-accent underline">
          Ver endereço e conexões
        </Link>
      </p>

      <div id="redes" className="mt-10 scroll-mt-16">
        <SectionTitle>Redes sociais</SectionTitle>
      </div>
      {apps ? (
        <div className="grid gap-6 lg:grid-cols-3">
          {apps
            .filter((s) => s.provider !== "tiktok_ads")
            .map((s) => (
              <AppCard key={s.provider} s={s} canManage={canManage} />
            ))}
        </div>
      ) : (
        <p className="text-base text-muted">
          As chaves dos apps são gerenciadas pela administração. As contas de cada cliente são conectadas na aba Redes
          do cliente.
        </p>
      )}
      <p className="mt-3 text-base text-muted">
        Depois de salvar as chaves, conecte as contas de cada cliente na página do cliente, aba Redes.
      </p>

      <div id="campanhas" className="mt-10 scroll-mt-16">
        <SectionTitle>Campanhas</SectionTitle>
        <AdsConnections auth={auth} tiktokApp={tiktokAds ? <AppBody s={tiktokAds} canManage={canManage} /> : null} />
      </div>

      <div id="seo" className="mt-10 scroll-mt-16">
        <SectionTitle>Busca do Google</SectionTitle>
        <SeoConnection auth={auth} />
      </div>

      <SectionTitle className="mt-10">Produção</SectionTitle>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader
            title="Google Drive"
            description="Fotos e vídeos das pastas dos clientes, só leitura"
            actions={<StatusBadge ok={drive.configured} />}
          />
          <div className="space-y-3 p-5 text-base">
            <p className="text-muted">{drive.detail}</p>
            {!drive.configured ? (
              <ol className="list-decimal space-y-1 pl-5 text-muted">
                <li>No Google Cloud, ative a API do Google Drive e crie uma conta de serviço.</li>
                <li>
                  Gere a chave JSON da conta de serviço e defina o conteúdo em {code("GOOGLE_SERVICE_ACCOUNT_JSON")} na
                  configuração do servidor.
                </li>
                <li>Compartilhe a pasta de cada cliente com o e-mail da conta de serviço, como Leitor.</li>
                <li>Na página do cliente, aba Arquivos, cole o link da pasta e use Importar agora.</li>
              </ol>
            ) : null}
          </div>
        </Card>
        <Card>
          <CardHeader
            title="Cores pelo @ do Instagram"
            description="Consulta de perfis comerciais para sugerir as cores da marca"
            actions={<StatusBadge ok={instagram.configured} />}
          />
          <div className="space-y-3 p-5 text-base">
            <p className="text-muted">{instagram.detail}</p>
            {!instagram.configured ? (
              <p className="text-muted">Sem isso, use as imagens do cliente no perfil da marca.</p>
            ) : null}
          </div>
        </Card>
        {canManage ? (
          <Card>
            <CardHeader title="Saúde do sistema" />
            <ul className="divide-y divide-line">
              {checks.map((c) => (
                <li key={c.name} className="flex items-start gap-3 px-5 py-3 text-base">
                  <Badge tone={c.ok ? "success" : c.name === "Provedor de IA" ? "warning" : "danger"}>
                    {c.ok ? "OK" : "Atenção"}
                  </Badge>
                  <div>
                    <div className="font-medium text-fg">{c.name}</div>
                    <div data-ambiente className="text-sm text-muted">
                      {c.detail}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </Card>
        ) : null}
      </div>

      {canManage && smtp && webhooks ? (
        <>
          <SectionTitle className="mt-10">Avisos</SectionTitle>
          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader
                title="E-mail"
                description="Pedidos de aprovação, decisões e publicações com falha"
                actions={smtp.configured ? <Badge>Configurado</Badge> : <StatusBadge ok={false} />}
              />
              <div className="space-y-4 p-5">
                <SmtpForm initial={smtp} />
                {smtp.configured ? (
                  <div className="flex flex-wrap items-start justify-between gap-3 border-t border-line pt-3">
                    <SmtpTestButton />
                    <InlineAction
                      action={removeSmtpAction}
                      fields={{}}
                      label="Desligar e-mail"
                      tone="danger"
                      confirmMessage="Desligar o envio de e-mails? Os avisos deixam de sair."
                    />
                  </div>
                ) : null}
              </div>
            </Card>
            <Card>
              <CardHeader title="Webhooks" description="Para automações no n8n, Zapier ou Make" />
              <div className="space-y-4 p-5">
                {webhooks.length ? (
                  <ul className="divide-y divide-line rounded-md border border-line">
                    {webhooks.map((w) => (
                      <li key={w.id} className="space-y-1 px-4 py-3 text-base">
                        <div className="font-medium break-all text-fg">{w.url}</div>
                        <div className="text-muted">{w.events.map((e) => WEBHOOK_EVENT_LABELS[e]).join(" · ")}</div>
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                          {w.lastAt ? (
                            <span className={w.lastError ? "text-danger" : "text-ok"}>
                              {w.lastError ? `Falhou (${w.lastError})` : `Entregue (HTTP ${w.lastStatus})`} ·{" "}
                              {formatDateTime(w.lastAt)}
                            </span>
                          ) : (
                            <span className="text-muted">Nenhum envio ainda</span>
                          )}
                          <InlineAction
                            action={webhookOpAction}
                            fields={{ id: w.id, op: "test" }}
                            label="Enviar teste"
                            pendingText="Enviando..."
                          />
                          <InlineAction
                            action={webhookOpAction}
                            fields={{ id: w.id, op: "delete" }}
                            label="Remover"
                            tone="danger"
                            confirmMessage="Remover este webhook?"
                          />
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : null}
                <WebhookForm events={WEBHOOK_EVENTS.map((e) => [e, WEBHOOK_EVENT_LABELS[e]])} />
              </div>
            </Card>
          </div>
        </>
      ) : null}
    </>
  );
}
