import { NextResponse } from "next/server";
import { CORS, oauthFailure, preflight, readLimited } from "@/server/mcp/http";
import { exchangeToken } from "@/server/mcp/oauth";

/** Troca o código por uma chave de acesso e renova a chave vencida. */
export async function POST(request: Request) {
  try {
    const form = new URLSearchParams(await readLimited(request, 10_000));
    return NextResponse.json(await exchangeToken(form), {
      headers: { ...CORS, "cache-control": "no-store", pragma: "no-cache" },
    });
  } catch (err) {
    return oauthFailure(err);
  }
}

export { preflight as OPTIONS };
