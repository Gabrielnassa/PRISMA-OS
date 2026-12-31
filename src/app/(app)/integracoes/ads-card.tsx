import type { ReactNode } from "react";
import { Alert, Card, CardHeader, Dot, buttonClass, formatDateTime } from "@/components/ui";
import { InlineAction } from "@/components/inline-action";
import { plural } from "@/lib/text";
import { PLATFORM_INFO, type AdPlatform } from "@/lib/ads/platforms";
import type { AuthContext } from "@/server/auth/types";
import { can } from "@/server/authz/permissions";
import {
  adsConnectionState,
  listAdsConnections,
  type AdsConnection,
  type PlatformConnectionState,
} from "@/server/services/ads-connections";
import { SystemUserForm } from "./ads-forms";
import { adsConnectionOpAction } from "./actions";

const code = (t: string) => <code className="rounded-sm bg-surface-2 px-1 font-mono text-sm text-fg">{t}</code>;
const start = (platform: AdPlatform, extra = "") => `/api/conexoes/anuncios/iniciar?plataforma=${platform}${extra}`;

/** Conexões da agência para ler campanhas: Meta Ads, Google Ads e TikTok Ads. */
export async function AdsConnections({ auth, tiktokApp }: { auth: AuthContext; tiktokApp: ReactNode }) {
  const canConnect = can(auth.role, "ads.connect");
  const [state, connections] = await Promise.all([
    adsConnectionState(auth),
    canConnect ? listAdsConnections(auth) : ([] as AdsConnection[]),
  ]);
  if (!canConnect)
    return (
      <p className="text-base text-muted">
        {state.connected
          ? "A leitura de campanhas está conectada. Ligue as contas na aba Tráfego de cada cliente."
          : "A leitura de campanhas é conectada pela administração."}
      </p>
    );
  const card = (platform: AdPlatform) => ({
    platform,
    state: state.platforms[platform],
    connections: connections.filter((c) => c.platform === platform),
  });
  return (
    <div className="grid items-start gap-6 lg:grid-cols-2">
      <div className="lg:col-span-2">
        <MetaCard {...card("meta")} />
      </div>
      <GoogleCard {...card("google")} />
      <TikTokCard {...card("tiktok")} app={tiktokApp} />
    </div>
  );
}

interface CardData {
  platform: AdPlatform;
  state: PlatformConnectionState;
  connections: AdsConnection[];
}

function PlatformCard({
  platform,
  state,
  connections,
  description,
  children,
}: CardData & { description: string; children: ReactNode }) {
  return (
    <Card>
      <CardHeader
        title={PLATFORM_INFO[platform].name}
        description={description}
        actions={
          state.needsReconnect ? (
            <Dot tone="danger">Reconectar</Dot>
          ) : (
            <Dot tone={state.connected ? "success" : "neutral"}>{state.connected ? "Ativa" : "Não ligada"}</Dot>
          )
        }
      />
      <div className="flex flex-col gap-5 p-5 text-base">
        {connections.length ? (
          <ul className="divide-y divide-line">
            {connections.map((c) => (
              <ConnectionRow key={c.id} connection={c} />
            ))}
          </ul>
        ) : null}
        {children}
      </div>
    </Card>
  );
}

function access(c: AdsConnection): string {
  if (c.platform !== "meta") return "só leitura";
  return `${c.kind === "system_user" ? "usuário do sistema" : "login do Facebook"} · ${c.canChange ? "lê e muda campanhas" : "só leitura"}`;
}

function ConnectionRow({ connection: c }: { connection: AdsConnection }) {
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2 first:pt-0">
      <span className="font-medium break-all text-fg">{c.label}</span>
      <span className="text-muted">
        {plural(c.accountCount, "conta de anúncios", "contas de anúncios")}
        {` · ${access(c)}`}
        {c.expiresAt ? ` · vence em ${formatDateTime(c.expiresAt).slice(0, 10)}` : ""}
      </span>
      <span className="ml-auto flex items-center gap-4">
        {c.status === "active" ? (
          <InlineAction
            action={adsConnectionOpAction}
            fields={{ op: "refresh", platform: c.platform }}
            label="Buscar contas"
            pendingText="Buscando..."
          />
        ) : null}
        <InlineAction
          action={adsConnectionOpAction}
          fields={{ op: "disconnect", id: c.id }}
          label="Remover"
          tone="danger"
          confirmMessage={`Remover a conexão de ${c.label}? As campanhas param de atualizar; os números já lidos ficam.`}
        />
      </span>
      {c.status === "reconnect" ? (
        <div className="w-full">
          <Alert tone="danger" title="Conecte de novo">
            {c.lastError}
          </Alert>
        </div>
      ) : null}
    </li>
  );
}

function MetaCard(data: CardData) {
  const { state, connections } = data;
  return (
    <PlatformCard
      {...data}
      description="Facebook e Instagram: campanhas e números. Mudar campanhas é opcional e sempre passa por aprovação"
    >
      {!state.appReady ? (
        <p className="text-muted">
          Primeiro salve as chaves do app da Meta no cartão Instagram e Facebook, acima. O mesmo app lê as campanhas.
        </p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <a href={start("meta")} className={buttonClass(state.connected ? "secondary" : "primary", "sm")}>
              {connections.some((c) => c.kind === "user_login")
                ? "Entrar de novo com o Facebook"
                : "Entrar com o Facebook"}
            </a>
            <a href={start("meta", "&mudancas=1")} className={buttonClass("secondary", "sm")}>
              Entrar e permitir mudanças
            </a>
            <span className="text-muted">O acesso vale cerca de 60 dias e depois pede um novo login.</span>
          </div>
          <details>
            <summary className="cursor-pointer text-accent hover:underline">
              Usar um token de usuário do sistema
            </summary>
            <ol className="mt-2 mb-4 list-decimal space-y-1.5 pl-5 leading-relaxed text-muted">
              <li>No Gerenciador de Negócios, abra Configurações, Usuários do sistema e crie um usuário.</li>
              <li>Dê a ele acesso às contas de anúncios, para ver o desempenho.</li>
              <li>
                Em Gerar token, escolha o mesmo app salvo aqui, a validade Nunca e marque {code("ads_read")} e{" "}
                {code("business_management")}. Para também pausar e mudar verba pelo Prisma, marque{" "}
                {code("ads_management")} e dê acesso para gerenciar campanhas.
              </li>
            </ol>
            <SystemUserForm />
          </details>
        </>
      )}
      <details>
        <summary className="cursor-pointer text-accent hover:underline">Contas de clientes e revisão da Meta</summary>
        <div className="mt-2 space-y-2 leading-relaxed text-muted">
          <p>
            Contas que a sua agência administra no próprio Gerenciador de Negócios funcionam com o acesso padrão, sem
            revisão.
          </p>
          <p>
            Para ler contas de terceiros, a Meta exige a revisão do app, com acesso avançado a {code("ads_read")} (e a{" "}
            {code("ads_management")}, para mudar campanhas). O limite maior de consultas só é liberado depois de 500
            chamadas em 15 dias, com menos de 15% de erros.
          </p>
        </div>
      </details>
    </PlatformCard>
  );
}

function GoogleCard(data: CardData) {
  const { state, connections } = data;
  return (
    <PlatformCard {...data} description="Campanhas do Google e os termos buscados. Só leitura">
      {!state.appReady ? (
        <p className="text-muted">Primeiro salve as chaves do Google no cartão YouTube, Google Ads e SEO, acima.</p>
      ) : (
        <div>
          <a href={start("google")} className={buttonClass(state.connected ? "secondary" : "primary", "sm")}>
            {connections.length ? "Entrar com outra conta ou de novo" : "Entrar com o Google"}
          </a>
        </div>
      )}
      <details>
        <summary className="cursor-pointer text-accent hover:underline">O que preparar no Google</summary>
        <ol className="mt-2 list-decimal space-y-1.5 pl-5 leading-relaxed text-muted">
          <li>Ative a Google Ads API no mesmo projeto do Google Cloud que tem as chaves salvas aqui.</li>
          <li>
            Na página dessa API, confira o nível de acesso. Projeto novo pode começar só com contas de teste; peça o
            acesso às contas reais por lá.
          </li>
          <li>Entre com a conta Google que acessa a conta de administrador (MCC) ou as contas dos clientes.</li>
          <li>
            Enquanto a tela de consentimento estiver em teste, o Google derruba o acesso a cada 7 dias. Publique o app
            para ele durar.
          </li>
        </ol>
      </details>
    </PlatformCard>
  );
}

function TikTokCard({ app, ...data }: CardData & { app: ReactNode }) {
  const { state, connections } = data;
  return (
    <PlatformCard {...data} description="Campanhas, grupos e anúncios do TikTok for Business. Só leitura">
      {!state.appReady ? (
        <p className="text-muted">
          Os anúncios usam um app próprio, do TikTok for Business. Crie o app e salve as chaves abaixo.
        </p>
      ) : (
        <div>
          <a href={start("tiktok")} className={buttonClass(state.connected ? "secondary" : "primary", "sm")}>
            {connections.length ? "Entrar com outra conta ou de novo" : "Entrar com o TikTok"}
          </a>
        </div>
      )}
      {app ? (
        <details open={!state.appReady}>
          <summary className="cursor-pointer text-accent hover:underline">App do TikTok for Business</summary>
          <div className="mt-4">{app}</div>
        </details>
      ) : null}
    </PlatformCard>
  );
}
