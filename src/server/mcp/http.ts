import { NextResponse } from "next/server";
import { OAuthError } from "./oauth";

/** Metadados e login precisam ser legíveis por aplicativos em outros endereços; nenhum usa cookie. */
export const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, mcp-protocol-version, mcp-method, mcp-name",
  "access-control-expose-headers": "www-authenticate",
} as const;

export const preflight = () => new Response(null, { status: 204, headers: CORS });

export function oauthFailure(err: unknown): NextResponse {
  if (err instanceof OAuthError)
    return NextResponse.json(
      { error: err.code, error_description: err.message },
      { status: err.status, headers: { ...CORS, "cache-control": "no-store" } },
    );
  console.error(JSON.stringify({ level: "error", msg: "oauth.failed", error: (err as Error).message }));
  return NextResponse.json({ error: "server_error" }, { status: 500, headers: CORS });
}

/** Lê o corpo com limite: estas rotas aceitam chamadas sem login. */
export async function readLimited(request: Request, maxBytes: number): Promise<string> {
  if (Number(request.headers.get("content-length") ?? 0) > maxBytes)
    throw new OAuthError("invalid_request", "Pedido grande demais.", 413);
  const body = await request.text();
  if (body.length > maxBytes) throw new OAuthError("invalid_request", "Pedido grande demais.", 413);
  return body;
}
