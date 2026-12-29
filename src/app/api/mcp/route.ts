import { CORS, preflight } from "@/server/mcp/http";
import { mcpUrls, resolveAccessToken } from "@/server/mcp/oauth";
import { handleMcp } from "@/server/mcp/server";

export const dynamic = "force-dynamic";
export const maxDuration = 110;

/** Servidor MCP do PRISMA OS: cada chamada traz a chave da pessoa que conectou. */
async function handle(request: Request): Promise<Response> {
  const urls = mcpUrls();
  if (!urls) return Response.json({ error: "APP_URL não definida." }, { status: 503 });
  // A chave vai no cabeçalho, nunca em cookie: um site qualquer não consegue usar a sessão da pessoa.
  const token = request.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
  const session = token ? await resolveAccessToken(token) : null;
  if (!token || !session)
    return Response.json(
      { error: "invalid_token", error_description: "Conecte-se ao PRISMA OS." },
      {
        status: 401,
        headers: {
          ...CORS,
          "www-authenticate": `Bearer ${token ? 'error="invalid_token", ' : ""}resource_metadata="${urls.metadata}", scope="ler escrever"`,
        },
      },
    );
  const res = await handleMcp(request, session, token);
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS)) headers.set(k, v);
  headers.set("cache-control", "no-store");
  return new Response(res.body, { status: res.status, headers });
}

export { handle as GET, handle as POST, handle as DELETE, preflight as OPTIONS };
