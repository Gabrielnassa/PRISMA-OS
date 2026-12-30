import { many, type Queryable } from "../db";

/**
 * Investimento em anúncios por cliente e mês. É o único ponto em que os
 * resultados leem esse número. O valor digitado vale primeiro, porque pode somar
 * outras plataformas; em branco, vale o gasto lido das contas da Meta em reais.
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
  const params = [q.organizationId, q.clientIds, `${q.from}-01`, `${q.to}-01`];
  type Row = { client_id: string; month: string; amount: string };
  const typed = await many<Row>(
    tx,
    `SELECT client_id, to_char(month, 'YYYY-MM') AS month, ad_spend AS amount FROM client_monthly_results
     WHERE organization_id = $1 AND client_id = ANY($2::uuid[]) AND month BETWEEN $3::date AND $4::date AND ad_spend IS NOT NULL`,
    params,
  );
  // Só meses cobertos desde o primeiro dia por todas as contas do cliente: gasto pela metade não é o do mês.
  const read = await many<Row>(
    tx,
    `SELECT m.client_id, to_char(m.date, 'YYYY-MM') AS month, sum(m.spend) AS amount
     FROM ad_metrics_daily m JOIN ad_entities e ON e.id = m.entity_id AND e.level = 'campaign' JOIN ad_accounts a ON a.id = e.ad_account_id
     WHERE m.organization_id = $1 AND m.client_id = ANY($2::uuid[]) AND m.date >= $3::date AND m.date < $4::date + interval '1 month'
       AND NOT EXISTS (SELECT 1 FROM ad_accounts x WHERE x.client_id = m.client_id
                       AND (x.currency <> 'BRL' OR x.backfilled_at IS NULL OR (x.backfilled_at AT TIME ZONE x.timezone)::date - 90 > date_trunc('month', m.date)::date))
     GROUP BY m.client_id, to_char(m.date, 'YYYY-MM')`,
    params,
  );
  const entries = (rows: Row[], source: AdSpend["source"]) =>
    rows.map((r): [string, AdSpend] => [adSpendKey(r.client_id, r.month), { amount: Number(r.amount), source }]);
  return new Map([...entries(read, "synced"), ...entries(typed, "manual")]);
}
