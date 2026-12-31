import { clientIpFrom } from "@/server/auth/next";
import { env } from "@/server/env";
import {
  assertPageOrigin,
  corsHeaders,
  htmlMessage,
  intakeError,
  preflight,
  readIntakeBody,
  wantsHtml,
} from "@/server/intake-http";
import { NotFoundError } from "@/server/errors";
import { checkLeadLimits, findIntakePage, receiveLead } from "@/server/services/lead-intake";

type Context = { params: Promise<{ token: string }> };

export async function OPTIONS(request: Request, { params }: Context) {
  return preflight(await findIntakePage((await params).token), request);
}

/** Recebe um lead de uma página de destino (JSON ou formulário). O token do endereço é a autorização. */
export async function POST(request: Request, { params }: Context) {
  const origin = request.headers.get("origin");
  let headers = corsHeaders(null, origin);
  try {
    const page = await findIntakePage((await params).token);
    headers = corsHeaders(page, origin);
    if (!page) throw new NotFoundError("Endereço não encontrado.");
    assertPageOrigin(page, origin);
    await checkLeadLimits(page, clientIpFrom(request.headers, env().TRUST_PROXY));
    const { redirect } = await receiveLead(page, await readIntakeBody(request), request.headers.get("idempotency-key"));
    if (wantsHtml(request)) {
      if (redirect) return new Response(null, { status: 303, headers: { ...headers, location: redirect } });
      return htmlMessage("Recebemos seus dados", "Em breve entraremos em contato.", 200, headers);
    }
    return Response.json(
      { ok: true, ...(redirect ? { redirect } : {}) },
      { headers: { ...headers, "cache-control": "no-store" } },
    );
  } catch (err) {
    return intakeError(err, request, headers);
  }
}
