import type { AiId } from "@/lib/ai-catalog";

/** Um modelo de uma IA. */
export interface ModelRef {
  id: AiId;
  model: string;
}

/** Escolha salva para uma tarefa. Modelo nulo: o padrão da IA. Sem reserva: `fallback` nulo. */
export interface AiRoute {
  primary: { id: AiId; model: string | null };
  fallback: { id: AiId; model: string | null } | null;
}

/**
 * Quem atende uma tarefa: a principal e, se houver, a reserva, sempre entre as
 * IAs conectadas. Com escolha salva, ela vale; se nenhuma das escolhidas estiver
 * conectada (chave removida), volta para a ordem sugerida, para a tarefa não parar.
 */
export function chooseChain(input: {
  order: readonly AiId[];
  /** AI_PROVIDER: vem primeiro na escolha automática. */
  preferred: AiId | null;
  connected: ModelRef[];
  route: AiRoute | null;
}): ModelRef[] {
  const models = new Map(input.connected.map((c) => [c.id, c.model]));
  if (input.route) {
    const picked = [input.route.primary, input.route.fallback]
      .filter((r) => r !== null)
      .filter((r) => models.has(r.id))
      .map((r) => ({ id: r.id, model: r.model ?? models.get(r.id)! }));
    if (picked.length) return picked;
  }
  const order = input.preferred
    ? [input.preferred, ...input.order.filter((id) => id !== input.preferred)]
    : [...input.order];
  return order
    .filter((id) => models.has(id))
    .slice(0, 2)
    .map((id) => ({ id, model: models.get(id)! }));
}

/**
 * Falhas em que a reserva assume: o problema é da IA ou da conta, não do pedido.
 * Recusa por política nunca passa adiante, e pedido inválido, resposta cortada ou
 * fora do formato seguem o tratamento de sempre (nova tentativa pela fila ou erro).
 */
const FALLBACK_CODES = new Set([
  "auth_failed",
  "permission_denied",
  "not_found",
  "insufficient_quota",
  "rate_limited",
  "provider_unavailable",
  "timeout",
  "connection_error",
  "api_error",
  "failed",
]);

export function canFallBack(code: string): boolean {
  return FALLBACK_CODES.has(code);
}
