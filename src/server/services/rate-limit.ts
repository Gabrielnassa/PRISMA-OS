import { one, systemCtx, withTx } from "../db";
import { RateLimitError } from "../errors";

/**
 * Limite de uso dos endereços públicos (recebimento de leads, visitas, NPS):
 * janela fixa contada no banco, então vale para todos os processos. Conta em
 * transação própria: o pedido recusado depois também gasta o limite.
 */
export async function hitRateLimit(bucket: string, limit: number, windowSeconds: number): Promise<void> {
  const r = await withTx(systemCtx("rate_limit"), (tx) =>
    one<{ hits: number }>(
      tx,
      `INSERT INTO public_rate_limits (bucket, window_start)
       VALUES ($1, to_timestamp(floor(extract(epoch FROM now()) / $2) * $2))
       ON CONFLICT (bucket, window_start) DO UPDATE SET hits = public_rate_limits.hits + 1
       RETURNING hits`,
      [bucket, windowSeconds],
    ),
  );
  if (r.hits > limit) throw new RateLimitError("Muitos envios em pouco tempo. Aguarde e tente de novo.");
}
