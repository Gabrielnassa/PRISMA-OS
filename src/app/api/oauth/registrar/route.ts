import { NextResponse } from "next/server";
import { CORS, oauthFailure, preflight, readLimited } from "@/server/mcp/http";
import { OAuthError, registerClient } from "@/server/mcp/oauth";

/** Registro automático do aplicativo (RFC 7591), feito pelo próprio Claude ao adicionar o conector. */
export async function POST(request: Request) {
  try {
    const body = await readLimited(request, 10_000);
    let json: unknown;
    try {
      json = JSON.parse(body);
    } catch {
      throw new OAuthError("invalid_client_metadata", "O corpo precisa ser JSON.");
    }
    const c = await registerClient(json);
    return NextResponse.json(
      {
        client_id: c.id,
        client_name: c.name,
        redirect_uris: c.redirectUris,
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      },
      { status: 201, headers: { ...CORS, "cache-control": "no-store" } },
    );
  } catch (err) {
    return oauthFailure(err);
  }
}

export { preflight as OPTIONS };
