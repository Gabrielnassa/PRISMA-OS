import "server-only";
import { AppError, ForbiddenError, ValidationError, toUserMessage } from "./errors";
import type { IntakePage } from "./services/lead-intake";

/**
 * HTTP dos endereços públicos de recebimento. CORS estrito: só a origem da
 * própria página recebe os cabeçalhos; outra origem no navegador é recusada.
 * Chamadas de servidor (ferramentas de formulário) não têm Origin e passam.
 */

export const MAX_INTAKE_BYTES = 16 * 1024;

export function corsHeaders(page: IntakePage | null, origin: string | null): Record<string, string> {
  if (!page || !origin || origin !== page.origin) return { vary: "Origin" };
  return { vary: "Origin", "access-control-allow-origin": page.origin };
}

export function assertPageOrigin(page: IntakePage, origin: string | null): void {
  if (origin !== null && origin !== page.origin) throw new ForbiddenError("Origem não autorizada.");
}

export function preflight(page: IntakePage | null, request: Request): Response {
  const origin = request.headers.get("origin");
  const headers = corsHeaders(page, origin);
  if (!page) return new Response(null, { status: 404, headers });
  if (origin !== page.origin) return new Response(null, { status: 403, headers });
  return new Response(null, {
    status: 204,
    headers: {
      ...headers,
      "access-control-allow-methods": "POST, OPTIONS",
      "access-control-allow-headers": "content-type, idempotency-key",
      "access-control-max-age": "3600",
    },
  });
}

class PayloadTooLargeError extends AppError {
  constructor() {
    super("payload_too_large", "Envio grande demais.", 413);
  }
}

/** Lê o corpo sem passar do limite, com ou sem Content-Length. */
async function readLimited(request: Request): Promise<string> {
  if (Number(request.headers.get("content-length") ?? 0) > MAX_INTAKE_BYTES) throw new PayloadTooLargeError();
  if (!request.body) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_INTAKE_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new PayloadTooLargeError();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function readIntakeBody(request: Request): Promise<Record<string, unknown>> {
  const type = (request.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (type !== "application/json" && type !== "application/x-www-form-urlencoded")
    throw new AppError("unsupported_media_type", "Envie JSON ou formulário (application/x-www-form-urlencoded).", 415);
  const body = await readLimited(request);
  if (type === "application/x-www-form-urlencoded") return Object.fromEntries(new URLSearchParams(body));
  try {
    const json: unknown = JSON.parse(body);
    if (json && typeof json === "object" && !Array.isArray(json)) return json as Record<string, unknown>;
  } catch {
    // cai no erro abaixo
  }
  throw new ValidationError("JSON inválido.");
}

/** Formulário HTML enviado direto pelo navegador (sem JavaScript) espera uma página, não JSON. */
export function wantsHtml(request: Request): boolean {
  return (request.headers.get("accept") ?? "").includes("text/html");
}

export function htmlMessage(title: string, text: string, status: number, headers: Record<string, string>): Response {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  return new Response(
    `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="robots" content="noindex"><title>${esc(title)}</title><body style="font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem"><h1 style="font-size:1.25rem">${esc(title)}</h1><p>${esc(text)}</p></body></html>`,
    {
      status,
      headers: {
        ...headers,
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
        "cache-control": "no-store",
      },
    },
  );
}

/** Erro sem detalhe interno e sem os dados enviados, na resposta e no log. */
export function intakeError(err: unknown, request: Request, headers: Record<string, string>): Response {
  const known = err instanceof AppError;
  if (!known)
    console.error(
      JSON.stringify({
        level: "error",
        msg: "lead_intake.failed",
        error: (err as Error)?.name,
        code: (err as { code?: string })?.code,
      }),
    );
  const status = known ? err.status : 500;
  const extra = { ...headers, "cache-control": "no-store", ...(status === 429 ? { "retry-after": "60" } : {}) };
  const message = known ? toUserMessage(err) : "Não foi possível receber agora. Tente de novo em alguns minutos.";
  if (wantsHtml(request))
    return htmlMessage("Não foi possível enviar", `${message} Volte e tente de novo.`, status, extra);
  return Response.json({ ok: false, error: message }, { status, headers: extra });
}
