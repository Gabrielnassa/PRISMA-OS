import { Alert, Card, CardHeader, Dot, buttonClass } from "@/components/ui";
import { InlineAction } from "@/components/inline-action";
import { plural } from "@/lib/text";
import type { AuthContext } from "@/server/auth/types";
import { can } from "@/server/authz/permissions";
import { listSeoConnections, seoConnectionState } from "@/server/services/seo-connections";
import { seoConnectionOpAction } from "../seo/actions";

/** Conexão da agência com o Google Search Console. */
export async function SeoConnection({ auth }: { auth: AuthContext }) {
  const canConnect = can(auth.role, "seo.connect");
  const [state, connections] = await Promise.all([
    seoConnectionState(auth),
    canConnect ? listSeoConnections(auth) : [],
  ]);
  if (!canConnect)
    return (
      <p className="text-base text-muted">
        {state.connected
          ? "O Search Console está conectado. Ligue o site de cada cliente em SEO."
          : "O Search Console é conectado pela administração."}
      </p>
    );
  return (
    <Card>
      <CardHeader
        title="Google Search Console"
        description="Buscas, cliques e posição dos sites dos clientes. Só leitura"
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
                <span className="font-medium break-all text-fg">{c.label}</span>
                <span className="text-muted">{plural(c.siteCount, "site", "sites")}</span>
                <span className="ml-auto flex items-center gap-4">
                  {c.status === "active" ? (
                    <InlineAction
                      action={seoConnectionOpAction}
                      fields={{ op: "refresh" }}
                      label="Buscar sites"
                      pendingText="Buscando..."
                    />
                  ) : null}
                  <InlineAction
                    action={seoConnectionOpAction}
                    fields={{ op: "disconnect", id: c.id }}
                    label="Remover"
                    tone="danger"
                    confirmMessage={`Remover a conexão de ${c.label}? Os sites param de atualizar; os números já lidos ficam.`}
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
          <p className="text-muted">Primeiro salve as chaves do Google no cartão YouTube, Google Ads e SEO, acima.</p>
        ) : (
          <div>
            <a
              href="/api/conexoes/busca/iniciar"
              className={buttonClass(state.connected ? "secondary" : "primary", "sm")}
            >
              {connections.length ? "Entrar com outra conta ou de novo" : "Entrar com o Google"}
            </a>
          </div>
        )}
        <details>
          <summary className="cursor-pointer text-accent hover:underline">O que preparar no Google</summary>
          <ol className="mt-2 list-decimal space-y-1.5 pl-5 leading-relaxed text-muted">
            <li>Ative a Search Console API no mesmo projeto do Google Cloud que tem as chaves salvas aqui.</li>
            <li>Peça ao dono de cada site para incluir a conta Google da agência como usuária no Search Console.</li>
            <li>
              Site que ainda não está no Search Console precisa ser confirmado lá primeiro. Os números começam a contar
              a partir dessa data.
            </li>
            <li>
              Enquanto a tela de consentimento estiver em teste, o Google derruba o acesso a cada 7 dias. Publique o app
              para ele durar.
            </li>
          </ol>
        </details>
      </div>
    </Card>
  );
}
