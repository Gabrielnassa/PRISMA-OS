import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getAuth } from "@/server/auth/next";
import { AppError } from "@/server/errors";
import { MCP_SCOPE_LABELS, readAuthorizeRequest, type AuthorizeRequest, type RawParams } from "@/server/mcp/oauth";
import { AuthShell } from "../auth-shell";
import { buttonClass, cx } from "@/components/ui";

export const metadata: Metadata = { title: "Conectar assistente", referrer: "same-origin" };

export default async function ConnectPage({ searchParams }: { searchParams: Promise<RawParams> }) {
  const params = await searchParams;
  let request: AuthorizeRequest;
  try {
    request = await readAuthorizeRequest(params);
  } catch (err) {
    if (!(err instanceof AppError)) throw err;
    return (
      <AuthShell>
        <h1 className="text-lg font-semibold text-fg">Não foi possível conectar</h1>
        <p className="mt-2 text-base text-muted" role="alert">
          {err.message}
        </p>
      </AuthShell>
    );
  }
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (typeof v === "string") query.set(k, v);
  const auth = await getAuth();
  if (!auth) redirect(`/login?next=${encodeURIComponent(`/conectar?${query}`)}`);
  if (auth.mustChangePassword) redirect("/trocar-senha");

  return (
    <AuthShell>
      <h1 className="text-lg font-semibold text-fg">Conectar {request.clientName} ao PRISMA OS?</h1>
      <p className="mt-2 text-base text-muted">
        Você está como <span className="text-fg">{auth.userName}</span>, da {auth.organizationName}. O acesso segue o
        seu papel e os clientes que você vê.
      </p>
      <dl className="mt-5 border-y border-line py-3 text-base">
        <dt className="text-sm text-muted">Depois de conectar, você volta para</dt>
        <dd className="mt-0.5 font-mono break-all text-fg">{request.redirectHost}</dd>
      </dl>
      <form method="post" action="/api/oauth/autorizar" className="mt-5 flex flex-col gap-3">
        <input type="hidden" name="query" value={query.toString()} />
        <fieldset className="flex flex-col gap-2.5 text-base">
          <legend className="mb-2 font-medium text-fg">Permitir</legend>
          <label className="flex items-start gap-2.5 text-fg">
            <input type="checkbox" checked disabled readOnly className="mt-0.5 accent-accent" />
            {MCP_SCOPE_LABELS.ler}
          </label>
          {request.scopes.includes("escrever") ? (
            <label className="flex items-start gap-2.5 text-fg">
              <input type="checkbox" name="escrever" defaultChecked className="mt-0.5 accent-accent" />
              {MCP_SCOPE_LABELS.escrever}
            </label>
          ) : null}
        </fieldset>
        <div className="mt-2 flex gap-2">
          <button type="submit" name="decisao" value="sim" className={cx(buttonClass("primary"), "flex-1")}>
            Conectar
          </button>
          <button type="submit" name="decisao" value="nao" className={cx(buttonClass("secondary"), "flex-1")}>
            Cancelar
          </button>
        </div>
      </form>
      <p className="mt-5 text-sm text-muted">
        O assistente nunca aprova, publica, apaga ou muda verba. Você encerra o acesso quando quiser em Integrações.
      </p>
    </AuthShell>
  );
}
