import { NextResponse } from "next/server";
import { apiAuth, jsonError } from "@/server/http";
import { assessAll, consultantView, screenContext } from "@/server/services/consultant";

/** O que o painel do Consultor mostra para a tela aberta (`caminho`): o cliente dela ou a lista de clientes. */
export async function GET(request: Request) {
  try {
    const auth = await apiAuth();
    const path = new URL(request.url).searchParams.get("caminho") ?? "/";
    const { clientId, contentId } = await screenContext(auth, path.startsWith("/") ? path.slice(0, 500) : "/");
    const body = clientId
      ? { view: await consultantView(auth, clientId, contentId), clients: null }
      : {
          view: null,
          clients: (await assessAll(auth)).map(({ clientId, clientName, counts }) => ({
            clientId,
            clientName,
            counts,
          })),
        };
    return NextResponse.json(body, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    return jsonError(err);
  }
}
