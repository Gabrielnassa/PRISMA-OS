import { Alert, Card, CardHeader, Dot, buttonClass, formatDateTime } from "@/components/ui";
import { InlineAction } from "@/components/inline-action";
import { plural } from "@/lib/text";
import type { AuthContext } from "@/server/auth/types";
import { can } from "@/server/authz/permissions";
import { adsConnectionState, listAdsConnections, type AdsConnection } from "@/server/services/ads-connections";
import { SystemUserForm } from "./ads-forms";
import { adsConnectionOpAction } from "./actions";

const code = (t: string) => <code className="rounded-sm bg-surface-2 px-1 font-mono text-sm text-fg">{t}</code>;

/** Conexão da agência com a Meta para ler campanhas: login do Facebook ou token de usuário do sistema. */
export async function AdsConnectionCard({ auth }: { auth: AuthContext }) {
  const canConnect = can(auth.role, "ads.connect");
  const [state, connections] = await Promise.all([
    adsConnectionState(auth),
    canConnect ? listAdsConnections(auth) : ([] as AdsConnection[]),
  ]);
  if (!canConnect)
    return (
      <p className="text-base text-muted">
        {state.connected
          ? "A Meta está conectada para ler campanhas. Ligue as contas na aba Tráfego de cada cliente."
          : "A leitura de campanhas é conectada pela administração."}
      </p>
    );
  return (
    <Card>
      <CardHeader
        title="Meta Ads"
        description="Campanhas e números das contas de anúncios. Mudar campanhas é opcional e sempre passa por aprovação"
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
              <li key={c.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2 first:pt-0">
                <span className="font-medium text-fg">{c.label}</span>
                <span className="text-muted">
                  {c.kind === "system_user" ? "Usuário do sistema" : "Login do Facebook"}
                  {" · "}
                  {plural(c.accountCount, "conta de anúncios", "contas de anúncios")}
                  {c.canChange ? " · lê e muda campanhas" : " · só leitura"}
                  {c.expiresAt ? ` · vence em ${formatDateTime(c.expiresAt).slice(0, 10)}` : ""}
                </span>
                <span className="ml-auto flex items-center gap-4">
                  {c.status === "active" ? (
                    <InlineAction
                      action={adsConnectionOpAction}
                      fields={{ op: "refresh" }}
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
            ))}
          </ul>
        ) : null}
        {!state.appReady ? (
          <p className="text-muted">
            Primeiro salve as chaves do app da Meta no cartão Instagram e Facebook, acima. O mesmo app lê as campanhas.
          </p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-3">
              <a
                href="/api/conexoes/anuncios/iniciar"
                className={buttonClass(state.connected ? "secondary" : "primary", "sm")}
              >
                {connections.some((c) => c.kind === "user_login")
                  ? "Entrar de novo com o Facebook"
                  : "Entrar com o Facebook"}
              </a>
              <a href="/api/conexoes/anuncios/iniciar?mudancas=1" className={buttonClass("secondary", "sm")}>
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
      </div>
    </Card>
  );
}
