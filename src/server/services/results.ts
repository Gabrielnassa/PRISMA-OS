import { z } from "zod";
import { many, userCtx, withTx, type Queryable } from "../db";
import type { AuthContext } from "../auth/types";
import { assertCan } from "../authz/permissions";
import { ValidationError } from "../errors";
import {
  aggregateMetric,
  computeMetric,
  metricChange,
  type AggregateResult,
  type MetricChange,
  type MetricId,
  type MetricInputs,
  type MetricResult,
} from "@/lib/metrics";
import { PAID_SOURCES } from "@/lib/leads/sources";
import { adSpendForMonth, adSpendKey, type AdSpend } from "./ad-spend";
import { audit, userActor } from "./audit";
import { requireClient } from "./clients";
import { currentMonth, shiftMonth } from "./editorial";

/**
 * Resultados por cliente e mês: junta os números digitados pela equipe, o
 * investimento em anúncios, os leads, as visitas e o NPS, e calcula as
 * métricas de src/lib/metrics. O que falta fica em branco com o motivo.
 *
 * As conversões do funil são por mês de entrada do lead (dos leads que
 * entraram em maio, quantos chegaram a MQL até hoje).
 */

/** Métricas das telas de resultados, na ordem em que aparecem. */
export const RESULT_METRICS = [
  "roi",
  "roas",
  "cac",
  "cpl",
  "ltv",
  "ltv_cac",
  "arpa",
  "mrr",
  "arr",
  "churn",
  "nps",
  "conv_pagina",
  "conv_mql",
  "conv_sql",
  "conv_cliente",
  "conv_total",
] as const satisfies readonly MetricId[];
export type ResultMetricId = (typeof RESULT_METRICS)[number];

/** Campos digitados por mês, na ordem do formulário. */
const COLUMNS = {
  adSpend: "ad_spend",
  adRevenue: "ad_revenue",
  revenue: "revenue",
  grossMarginPct: "gross_margin_pct",
  teamCost: "team_cost",
  toolsCost: "tools_cost",
  agencyFee: "agency_fee",
  salesCost: "sales_cost",
  newCustomers: "new_customers",
  activeCustomersStart: "active_customers_start",
  cancelledCustomers: "cancelled_customers",
  mrr: "mrr",
} as const;
export type MonthlyField = keyof typeof COLUMNS;
export const MONTHLY_FIELDS = Object.keys(COLUMNS) as MonthlyField[];
export type MonthlyNumbers = Record<MonthlyField, number | null>;

const EMPTY: MonthlyNumbers = Object.fromEntries(MONTHLY_FIELDS.map((f) => [f, null])) as MonthlyNumbers;

const MonthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Mês inválido.");

interface MonthData {
  inputs: MetricInputs;
  saved: MonthlyNumbers;
  adSpend: AdSpend | null;
  /** Leads que viraram clientes no mês (pela data do fechamento), para conferir com o número digitado. */
  crm: { won: number; value: number };
}

const emptyMonth = (): MonthData => ({
  inputs: {
    leads: 0,
    paidLeads: 0,
    mqls: 0,
    sqls: 0,
    wonLeads: 0,
    pageVisits: 0,
    pageLeads: 0,
    promoters: 0,
    passives: 0,
    detractors: 0,
  },
  saved: EMPTY,
  adSpend: null,
  crm: { won: 0, value: 0 },
});

const monthsBetween = (last: string, count: number) =>
  Array.from({ length: count }, (_, i) => shiftMonth(last, i - count + 1));

/** Dados de cada cliente em cada mês. O RLS da transação limita o que aparece. */
async function loadMonths(
  tx: Queryable,
  organizationId: string,
  clientIds: string[],
  months: string[],
): Promise<Map<string, Map<string, MonthData>>> {
  const from = months[0]!;
  const to = months.at(-1)!;
  const data = new Map(clientIds.map((id) => [id, new Map(months.map((m) => [m, emptyMonth()]))]));
  const at = (clientId: string, month: string) => data.get(clientId)?.get(month);
  const range = [organizationId, clientIds, `${from}-01`, `${shiftMonth(to, 1)}-01`];
  const local = (col: string) => `to_char(${col} AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM')`;
  const within = (col: string) =>
    `organization_id = $1 AND client_id = ANY($2::uuid[]) AND ${col} >= $3::timestamp AT TIME ZONE 'America/Sao_Paulo' AND ${col} < $4::timestamp AT TIME ZONE 'America/Sao_Paulo'`;

  const saved = await many<{ client_id: string; month: string } & Record<string, string | number | null>>(
    tx,
    `SELECT client_id, to_char(month, 'YYYY-MM') AS month, ${Object.values(COLUMNS).join(", ")} FROM client_monthly_results
     WHERE organization_id = $1 AND client_id = ANY($2::uuid[]) AND month >= $3::date AND month < $4::date`,
    range,
  );
  for (const r of saved) {
    const d = at(r.client_id, r.month);
    if (!d) continue;
    d.saved = Object.fromEntries(
      MONTHLY_FIELDS.map((f) => [f, r[COLUMNS[f]] == null ? null : Number(r[COLUMNS[f]])]),
    ) as MonthlyNumbers;
    Object.assign(d.inputs, d.saved);
  }

  const spend = await adSpendForMonth(tx, { organizationId, clientIds, from, to });
  for (const [clientId, byMonth] of data)
    for (const [month, d] of byMonth) {
      d.adSpend = spend.get(adSpendKey(clientId, month)) ?? null;
      d.inputs.adSpend = d.adSpend?.amount ?? null;
    }

  const leads = await many<{
    client_id: string;
    month: string;
    leads: number;
    paid: number;
    mqls: number;
    sqls: number;
    won: number;
    pages: number;
  }>(
    tx,
    `SELECT client_id, ${local("received_at")} AS month, count(*)::int AS leads,
            count(*) FILTER (WHERE source = ANY($5::text[]))::int AS paid,
            count(mql_at)::int AS mqls, count(sql_at)::int AS sqls, count(customer_at)::int AS won,
            count(*) FILTER (WHERE entry = 'form' AND landing_page_id IS NOT NULL)::int AS pages
     FROM leads WHERE ${within("received_at")} GROUP BY 1, 2`,
    [...range, [...PAID_SOURCES]],
  );
  for (const r of leads) {
    const d = at(r.client_id, r.month);
    if (d)
      Object.assign(d.inputs, {
        leads: r.leads,
        paidLeads: r.paid,
        mqls: r.mqls,
        sqls: r.sqls,
        wonLeads: r.won,
        pageLeads: r.pages,
      });
  }

  const won = await many<{ client_id: string; month: string; n: number; value: string }>(
    tx,
    `SELECT client_id, ${local("customer_at")} AS month, count(*)::int AS n, coalesce(sum(value), 0) AS value
     FROM leads WHERE ${within("customer_at")} GROUP BY 1, 2`,
    range,
  );
  for (const r of won) {
    const d = at(r.client_id, r.month);
    if (d) d.crm = { won: r.n, value: Number(r.value) };
  }

  const visits = await many<{ client_id: string; month: string; n: number }>(
    tx,
    `SELECT client_id, to_char(day, 'YYYY-MM') AS month, sum(visits)::int AS n FROM landing_page_visits
     WHERE organization_id = $1 AND client_id = ANY($2::uuid[]) AND day >= $3::date AND day < $4::date GROUP BY 1, 2`,
    range,
  );
  for (const r of visits) {
    const d = at(r.client_id, r.month);
    if (d) d.inputs.pageVisits = r.n;
  }

  const nps = await many<{
    client_id: string;
    month: string;
    promoters: number;
    passives: number;
    detractors: number;
  }>(
    tx,
    `SELECT client_id, ${local("created_at")} AS month, count(*) FILTER (WHERE score >= 9)::int AS promoters,
            count(*) FILTER (WHERE score BETWEEN 7 AND 8)::int AS passives, count(*) FILTER (WHERE score <= 6)::int AS detractors
     FROM nps_responses WHERE ${within("created_at")} GROUP BY 1, 2`,
    range,
  );
  for (const r of nps) {
    const d = at(r.client_id, r.month);
    if (d) Object.assign(d.inputs, { promoters: r.promoters, passives: r.passives, detractors: r.detractors });
  }
  return data;
}

export type MetricCell<R extends MetricResult = MetricResult> = R & {
  /** Mudança contra o mês anterior; `null` quando um dos dois está em branco. */
  change: MetricChange | null;
};
type Cells<R extends MetricResult = MetricResult> = Record<ResultMetricId, MetricCell<R>>;

const cells = <R extends MetricResult>(
  current: (id: ResultMetricId) => R,
  previous: (id: ResultMetricId) => MetricResult | null,
): Cells<R> =>
  Object.fromEntries(
    RESULT_METRICS.map((id) => {
      const c = current(id);
      return [id, { ...c, change: metricChange(id, c.value, previous(id)?.value ?? null) }];
    }),
  ) as Cells<R>;

export interface ResultMonth {
  month: string;
  metrics: Cells;
  /** Números digitados no mês (`null` = não informado). */
  numbers: MonthlyNumbers;
  adSpend: AdSpend | null;
  leads: number;
  crm: { won: number; value: number };
}

export interface ClientResults {
  clientId: string;
  /** Do mês mais antigo para o mais recente. */
  months: ResultMonth[];
  /** Período inteiro: soma e depois divide, só com os meses completos de cada métrica. */
  period: Record<ResultMetricId, AggregateResult>;
}

const RangeSchema = z.object({
  /** Último mês do período (AAAA-MM). Padrão: o mês atual. */
  until: MonthSchema.optional(),
  months: z.number().int().min(1).max(24).default(6),
});
export type ResultsRange = z.input<typeof RangeSchema>;

function range(raw: ResultsRange): { months: string[]; all: string[] } {
  const p = RangeSchema.safeParse(raw);
  if (!p.success) throw new ValidationError("Período inválido.");
  // Um mês a mais, só para comparar o primeiro com o anterior.
  const all = monthsBetween(p.data.until ?? currentMonth(), p.data.months + 1);
  return { all, months: all.slice(1) };
}

const period = (rows: MetricInputs[], over: "months" | "clients") =>
  Object.fromEntries(RESULT_METRICS.map((id) => [id, aggregateMetric(id, rows, over)])) as Record<
    ResultMetricId,
    AggregateResult
  >;

/** Resultados de um cliente, mês a mês. */
export async function getClientResults(
  auth: AuthContext,
  clientId: string,
  raw: ResultsRange = {},
): Promise<ClientResults> {
  assertCan(auth.role, "results.view");
  const { months, all } = range(raw);
  const data = await withTx(userCtx(auth.userId), async (tx) => {
    await requireClient(tx, auth, clientId);
    return (await loadMonths(tx, auth.organizationId, [clientId], all)).get(clientId)!;
  });
  return {
    clientId,
    months: months.map((month) => {
      const d = data.get(month)!;
      const before = data.get(shiftMonth(month, -1))!;
      return {
        month,
        metrics: cells(
          (id) => computeMetric(id, d.inputs),
          (id) => computeMetric(id, before.inputs),
        ),
        numbers: d.saved,
        adSpend: d.adSpend,
        leads: d.inputs.leads ?? 0,
        crm: d.crm,
      };
    }),
    period: period(
      months.map((m) => data.get(m)!.inputs),
      "months",
    ),
  };
}

export interface OrganizationResults {
  month: string;
  /** Clientes não arquivados que a pessoa acessa, no mês pedido. */
  clients: Array<{ clientId: string; name: string; metrics: Cells; missing: number }>;
  /** Carteira inteira, mês a mês (do mais antigo para o mais recente). */
  portfolio: Array<{ month: string; metrics: Cells<AggregateResult> }>;
}

/** Todos os clientes no mês e a carteira somada ao longo do tempo. */
export async function getOrganizationResults(auth: AuthContext, raw: ResultsRange = {}): Promise<OrganizationResults> {
  assertCan(auth.role, "results.view");
  const { months, all } = range(raw);
  const month = months.at(-1)!;
  const { clients, data } = await withTx(userCtx(auth.userId), async (tx) => {
    const clients = await many<{ id: string; name: string }>(
      tx,
      "SELECT id, name FROM clients WHERE organization_id = $1 AND status <> 'archived' ORDER BY lower(name)",
      [auth.organizationId],
    );
    const ids = clients.map((c) => c.id);
    return { clients, data: await loadMonths(tx, auth.organizationId, ids, all) };
  });
  const inputs = (clientId: string, m: string) => data.get(clientId)!.get(m)!.inputs;
  const byMonth = new Map(
    all.map((m) => [
      m,
      period(
        clients.map((c) => inputs(c.id, m)),
        "clients",
      ),
    ]),
  );
  return {
    month,
    clients: clients.map((c) => ({
      clientId: c.id,
      name: c.name,
      metrics: cells(
        (id) => computeMetric(id, inputs(c.id, month)),
        (id) => computeMetric(id, inputs(c.id, shiftMonth(month, -1))),
      ),
      missing: MONTHLY_FIELDS.filter((f) => inputs(c.id, month)[f] == null).length,
    })),
    portfolio: months.map((m) => ({
      month: m,
      metrics: cells(
        (id) => byMonth.get(m)![id],
        (id) => byMonth.get(shiftMonth(m, -1))![id],
      ),
    })),
  };
}

// ---------------------------------------------------------------------------
// Números do mês
// ---------------------------------------------------------------------------

const money = z.number("Valor inválido.").min(0, "Não pode ser negativo.").max(999_999_999_999).nullable();
const count = z
  .number("Número inválido.")
  .int("Use um número inteiro.")
  .min(0, "Não pode ser negativo.")
  .max(100_000_000)
  .nullable();
const NumbersSchema = z
  .object({
    adSpend: money,
    adRevenue: money,
    revenue: money,
    grossMarginPct: z.number("Porcentagem inválida.").min(0, "De 0 a 100.").max(100, "De 0 a 100.").nullable(),
    teamCost: money,
    toolsCost: money,
    agencyFee: money,
    salesCost: money,
    newCustomers: count,
    activeCustomersStart: count,
    cancelledCustomers: count,
    mrr: money,
  } satisfies Record<MonthlyField, z.ZodType>)
  .refine(
    (d) =>
      d.cancelledCustomers === null ||
      d.activeCustomersStart === null ||
      d.cancelledCustomers <= d.activeCustomersStart,
    { path: ["cancelledCustomers"], message: "Não pode passar dos clientes ativos no início do mês." },
  )
  .refine((d) => d.adRevenue === null || d.revenue === null || d.adRevenue <= d.revenue, {
    path: ["adRevenue"],
    message: "Não pode passar da receita total.",
  });

/** Grava os números do mês. `null` apaga o valor (volta a "não informado"). */
export async function saveMonthlyNumbers(
  auth: AuthContext,
  clientId: string,
  rawMonth: string,
  raw: MonthlyNumbers,
): Promise<void> {
  assertCan(auth.role, "results.manage");
  const month = MonthSchema.safeParse(rawMonth);
  if (!month.success || month.data > currentMonth() || month.data < "2000-01")
    throw new ValidationError("Escolha um mês até o atual.");
  const p = NumbersSchema.safeParse(raw);
  if (!p.success) {
    const fieldErrors: Record<string, string> = {};
    for (const i of p.error.issues) fieldErrors[String(i.path[0])] ??= i.message;
    throw new ValidationError("Revise os campos destacados.", fieldErrors);
  }
  const cols = MONTHLY_FIELDS.map((f) => COLUMNS[f]);
  await withTx(userCtx(auth.userId), async (tx) => {
    await requireClient(tx, auth, clientId);
    await tx.query(
      `INSERT INTO client_monthly_results (client_id, organization_id, month, updated_by, ${cols.join(", ")})
       VALUES ($1, $2, $3, $4, ${cols.map((_, i) => `$${i + 5}`).join(", ")})
       ON CONFLICT (client_id, month) DO UPDATE SET updated_by = EXCLUDED.updated_by, updated_at = now(), ${cols.map((c) => `${c} = EXCLUDED.${c}`).join(", ")}`,
      [clientId, auth.organizationId, `${month.data}-01`, auth.userId, ...MONTHLY_FIELDS.map((f) => p.data[f])],
    );
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId,
      action: "results.updated",
      entityType: "client",
      entityId: clientId,
      metadata: { month: month.data, filled: MONTHLY_FIELDS.filter((f) => p.data[f] !== null) },
    });
  });
}
