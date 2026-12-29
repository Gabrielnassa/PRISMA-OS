import { NotFoundError } from "@/server/errors";
import { assertPageOrigin, corsHeaders, intakeError, preflight } from "@/server/intake-http";
import { findIntakePage, recordVisit } from "@/server/services/lead-intake";

type Context = { params: Promise<{ token: string }> };

export async function OPTIONS(request: Request, { params }: Context) {
  return preflight(await findIntakePage((await params).token), request);
}

/** Conta uma visita na página de destino. Não lê o corpo nem guarda nada de quem visitou. */
export async function POST(request: Request, { params }: Context) {
  const origin = request.headers.get("origin");
  let headers = corsHeaders(null, origin);
  try {
    const page = await findIntakePage((await params).token);
    headers = corsHeaders(page, origin);
    if (!page) throw new NotFoundError("Endereço não encontrado.");
    assertPageOrigin(page, origin);
    await recordVisit(page);
    return new Response(null, { status: 204, headers });
  } catch (err) {
    return intakeError(err, request, headers);
  }
}
