import { NextResponse } from "next/server";
import { CORS, preflight } from "@/server/mcp/http";
import { MCP_SCOPES, mcpUrls } from "@/server/mcp/oauth";

/** Diz ao assistente onde fazer login para usar o MCP (RFC 9728). */
export function GET() {
  const urls = mcpUrls();
  if (!urls) return NextResponse.json({ error: "APP_URL não definida." }, { status: 503, headers: CORS });
  return NextResponse.json(
    {
      resource: urls.resource,
      authorization_servers: [urls.issuer],
      bearer_methods_supported: ["header"],
      scopes_supported: MCP_SCOPES,
      resource_name: "PRISMA OS",
    },
    { headers: { ...CORS, "cache-control": "public, max-age=300" } },
  );
}

export { preflight as OPTIONS };
