import { many, type Queryable } from "../db";

/**
 * Investimento em anúncios por cliente e mês. É o único ponto em que os
 * resultados leem esse número. Hoje vale o valor digitado no mês; quando a
 * leitura das contas de anúncio estiver ligada, basta trocar aqui (ex.: valor
 * sincronizado quando existir, com `source: "synced"`, e o digitado como reserva).
 */
export interface AdSpend {
  amount: number;
  source: "manual" | "synced";
}

export const adSpendKey = (clientId: string, month: string) => `${clientId}:${month}`;

/**
 * Meses no formato AAAA-MM, inclusive nas duas pontas. Só aparecem no mapa
 * (chave de `adSpendKey`) os meses com valor informado: ausência não é zero.
 * O RLS da transação limita aos clientes que a pessoa acessa.
 */
export async function adSpendForMonth(
  tx: Queryable,
  q: { organizationId: string; clientIds: string[]; from: string; to: string },
): Promise<Map<string, AdSpend>> {
  const rows = await many<{ client_id: string; month: string; ad_spend: string }>(
    tx,
    `SELECT client_id, to_char(month, 'YYYY-MM') AS month, ad_spend FROM client_monthly_results
     WHERE organization_id = $1 AND client_id = ANY($2::uuid[]) AND month BETWEEN $3::date AND $4::date AND ad_spend IS NOT NULL`,
    [q.organizationId, q.clientIds, `${q.from}-01`, `${q.to}-01`],
  );
  return new Map(
    rows.map((r) => [adSpendKey(r.client_id, r.month), { amount: Number(r.ad_spend), source: "manual" as const }]),
  );
}
