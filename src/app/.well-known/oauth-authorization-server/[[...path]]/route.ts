import { NextResponse } from "next/server";
import { CORS, preflight } from "@/server/mcp/http";
import { MCP_SCOPES, mcpUrls } from "@/server/mcp/oauth";

/** Endereços do login por OAuth (RFC 8414). */
export function GET() {
  const urls = mcpUrls();
  if (!urls) return NextResponse.json({ error: "APP_URL não definida." }, { status: 503, headers: CORS });
  return NextResponse.json(
    {
      issuer: urls.issuer,
      authorization_endpoint: `${urls.issuer}/conectar`,
      token_endpoint: `${urls.issuer}/api/oauth/token`,
      registration_endpoint: `${urls.issuer}/api/oauth/registrar`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: MCP_SCOPES,
      authorization_response_iss_parameter_supported: true,
    },
    { headers: { ...CORS, "cache-control": "public, max-age=300" } },
  );
}

export { preflight as OPTIONS };
