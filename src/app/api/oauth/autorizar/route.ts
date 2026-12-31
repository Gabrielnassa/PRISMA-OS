import { cookies } from "next/headers";
import { resolveSession, SESSION_COOKIE } from "@/server/auth/service";
import { AppError } from "@/server/errors";
import { assertSameOrigin } from "@/server/http";
import { readLimited } from "@/server/mcp/http";
import { approve, denyUrl, readAuthorizeRequest } from "@/server/mcp/oauth";

/**
 * Resposta da tela "Conectar". É um formulário comum, sem JavaScript: a pessoa
 * consegue decidir mesmo antes de a página terminar de carregar.
 */
export async function POST(request: Request) {
  const go = (location: string) =>
    new Response(null, {
      status: 303,
      headers: { location, "cache-control": "no-store", "referrer-policy": "no-referrer" },
    });
  try {
    // Só a própria tela do sistema pode autorizar: outro site não consegue enviar este formulário.
    assertSameOrigin(request);
    const form = new URLSearchParams(await readLimited(request, 10_000));
    const query = form.get("query") ?? "";
    const auth = await resolveSession((await cookies()).get(SESSION_COOKIE)?.value);
    if (!auth || auth.mustChangePassword) return go(`/conectar?${new URLSearchParams(query)}`);
    // Tudo é conferido outra vez: os campos do formulário podem ter sido alterados.
    const pedido = await readAuthorizeRequest(Object.fromEntries(new URLSearchParams(query)));
    return go(
      form.get("decisao") === "sim" ? await approve(auth, pedido, form.get("escrever") === "on") : denyUrl(pedido),
    );
  } catch (err) {
    if (err instanceof AppError) return new Response(err.message, { status: err.status });
    console.error(JSON.stringify({ level: "error", msg: "oauth.authorize_failed", error: (err as Error).message }));
    return new Response("Não foi possível conectar. Tente de novo.", { status: 500 });
  }
}
