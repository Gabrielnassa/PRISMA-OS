import { z } from "zod";
import { joinTx, many, maybeOne, one, systemCtx, userCtx, withTx, type Queryable, type Tx } from "../db";
import type { AuthContext } from "../auth/types";
import { assertCan, can } from "../authz/permissions";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import { dateInTimeZone, shortDate } from "@/lib/ads/dates";
import { chargeState, contractDue, formatBrl, type ChargeState } from "@/lib/finance";
import { AGENCY_TIME_ZONE } from "@/lib/schedule-time";
import { plural } from "@/lib/text";
import { parseInput } from "../validate";
import { parseAmount } from "./ads-accounts";
import { audit, userActor } from "./audit";
import { requireClient } from "./clients";
import { shiftMonth } from "./editorial";
import { notifyUsers } from "./inbox";

/**
 * Financeiro da agência: quanto cada cliente paga, o que já entrou, as despesas
 * e a margem. É controle interno: o PRISMA não cobra, não emite nota e não
 * recebe pagamento; alguém marca o que foi pago.
 */

/** Avisa quando falta este tanto para vencer. */
const WARN_DAYS = 3;
const today = (now: Date) => dateInTimeZone(now, AGENCY_TIME_ZONE);
const isMonth = (v: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(v);

export interface Contract {
  clientId: string;
  clientName: string;
  monthlyFee: number | null;
  dueDay: number | null;
  startsOn: string | null;
  endsOn: string | null;
  notes: string;
}

export interface Charge {
  id: string;
  clientId: string;
  clientName: string;
  description: string;
  amount: number;
  dueOn: string;
  paidOn: string | null;
  state: ChargeState;
}

export interface Expense {
  id: string;
  clientId: string | null;
  clientName: string | null;
  description: string;
  amount: number;
  monthly: boolean;
  startsMonth: string;
  endsMonth: string | null;
}

export interface ClientResult {
  clientId: string;
  clientName: string;
  revenue: number;
  expenses: number;
  aiUsd: number;
  /** Nulo sem a cotação do dólar. */
  aiBrl: number | null;
}

export interface FinanceMonth {
  month: string;
  charges: Charge[];
  /** Vencidas de outros meses, para não sumirem da tela. */
  overdueBefore: Charge[];
  expenses: Expense[];
  clients: ClientResult[];
  usdBrl: number | null;
  totals: {
    revenue: number;
    received: number;
    open: number;
    /** Vencidas de todos os meses. */
    overdue: number;
    expenses: number;
    aiUsd: number;
    aiBrl: number | null;
  };
}

const CHARGE = `SELECT h.id, h.client_id, c.name AS client_name, h.description, h.amount::float8 AS amount, h.due_on::text AS due_on, h.paid_on::text AS paid_on,
       h.cancelled_at IS NOT NULL AS cancelled FROM client_charges h JOIN clients c ON c.id = h.client_id`;
type ChargeRow = {
  id: string;
  client_id: string;
  client_name: string;
  description: string;
  amount: number;
  due_on: string;
  paid_on: string | null;
  cancelled: boolean;
};
const toCharge = (r: ChargeRow, day: string): Charge => ({
  id: r.id,
  clientId: r.client_id,
  clientName: r.client_name,
  description: r.description,
  amount: r.amount,
  dueOn: r.due_on,
  paidOn: r.paid_on,
  state: chargeState({ dueOn: r.due_on, paidOn: r.paid_on, cancelled: r.cancelled }, day),
});
const sum = (list: number[]) => Math.round(list.reduce((a, b) => a + b, 0) * 100) / 100;

export async function getFinanceMonth(auth: AuthContext, month: string, now = new Date()): Promise<FinanceMonth> {
  assertCan(auth.role, "finance.view");
  if (!isMonth(month)) throw new ValidationError("Mês inválido.");
  const day = today(now);
  const first = `${month}-01`;
  return withTx(userCtx(auth.userId), async (tx) => {
    const params = [auth.organizationId, first];
    const charges = await many<ChargeRow>(
      tx,
      `${CHARGE} WHERE h.organization_id = $1 AND h.due_on >= $2::date AND h.due_on < ($2::date + interval '1 month') ORDER BY h.due_on, c.name`,
      params,
    );
    const late = await many<ChargeRow>(
      tx,
      `${CHARGE} WHERE h.organization_id = $1 AND h.paid_on IS NULL AND h.cancelled_at IS NULL AND h.due_on < $2::date
         AND NOT (h.due_on >= $3::date AND h.due_on < ($3::date + interval '1 month')) ORDER BY h.due_on, c.name`,
      [auth.organizationId, day, first],
    );
    const expenses = await many<{
      id: string;
      client_id: string | null;
      client_name: string | null;
      description: string;
      amount: number;
      starts: string;
      ends: string | null;
    }>(
      tx,
      `SELECT x.id, x.client_id, c.name AS client_name, x.description, x.amount::float8 AS amount, to_char(x.starts_month, 'YYYY-MM') AS starts, to_char(x.ends_month, 'YYYY-MM') AS ends
       FROM agency_expenses x LEFT JOIN clients c ON c.id = x.client_id
       WHERE x.organization_id = $1 AND x.starts_month <= $2::date AND (x.ends_month IS NULL OR x.ends_month >= $2::date)
       ORDER BY x.client_id IS NOT NULL, c.name, x.description`,
      params,
    );
    const ai = await many<{ client_id: string; client_name: string; usd: number }>(
      tx,
      `SELECT r.client_id, c.name AS client_name, sum(coalesce(r.cost_usd, r.estimated_cost_usd))::float8 AS usd
       FROM ai_runs r JOIN clients c ON c.id = r.client_id
       WHERE r.organization_id = $1 AND NOT r.is_demo AND r.created_at >= $2::date::timestamp AT TIME ZONE $3 AND r.created_at < ($2::date + interval '1 month') AT TIME ZONE $3
       GROUP BY r.client_id, c.name HAVING sum(coalesce(r.cost_usd, r.estimated_cost_usd)) > 0`,
      [...params, AGENCY_TIME_ZONE],
    );
    const rate = await maybeOne<{ usd_brl: number | null }>(
      tx,
      "SELECT usd_brl::float8 AS usd_brl FROM finance_settings WHERE organization_id = $1",
      [auth.organizationId],
    );
    const usdBrl = rate?.usd_brl ?? null;
    const inMonth = charges.map((r) => toCharge(r, day));
    const valid = inMonth.filter((c) => c.state !== "cancelada");
    const overdueBefore = late.map((r) => toCharge(r, day));
    const byClient = new Map<string, ClientResult>();
    const row = (clientId: string, clientName: string) => {
      const found = byClient.get(clientId) ?? {
        clientId,
        clientName,
        revenue: 0,
        expenses: 0,
        aiUsd: 0,
        aiBrl: usdBrl === null ? null : 0,
      };
      byClient.set(clientId, found);
      return found;
    };
    for (const c of valid) row(c.clientId, c.clientName).revenue += c.amount;
    for (const x of expenses) if (x.client_id) row(x.client_id, x.client_name!).expenses += x.amount;
    for (const a of ai) {
      const r = row(a.client_id, a.client_name);
      r.aiUsd = a.usd;
      r.aiBrl = usdBrl === null ? null : sum([a.usd * usdBrl]);
    }
    const clients = [...byClient.values()].sort((a, b) => a.clientName.localeCompare(b.clientName, "pt-BR"));
    return {
      month,
      charges: inMonth,
      overdueBefore,
      expenses: expenses.map((x) => ({
        id: x.id,
        clientId: x.client_id,
        clientName: x.client_name,
        description: x.description,
        amount: x.amount,
        monthly: x.ends !== x.starts,
        startsMonth: x.starts,
        endsMonth: x.ends,
      })),
      clients,
      usdBrl,
      totals: {
        revenue: sum(valid.map((c) => c.amount)),
        received: sum(valid.filter((c) => c.state === "paga").map((c) => c.amount)),
        open: sum(valid.filter((c) => c.state !== "paga").map((c) => c.amount)),
        overdue: sum([...inMonth, ...overdueBefore].filter((c) => c.state === "vencida").map((c) => c.amount)),
        expenses: sum(expenses.map((x) => x.amount)),
        aiUsd: clients.reduce((s, c) => s + c.aiUsd, 0),
        aiBrl: usdBrl === null ? null : sum(clients.map((c) => c.aiBrl ?? 0)),
      },
    };
  });
}

/** Contrato de cada cliente ativo (com os valores vazios de quem ainda não tem). */
export async function listContracts(auth: AuthContext): Promise<Contract[]> {
  assertCan(auth.role, "finance.view");
  const rows = await withTx(userCtx(auth.userId), (tx) =>
    many<{
      id: string;
      name: string;
      fee: number | null;
      due_day: number | null;
      starts_on: string | null;
      ends_on: string | null;
      notes: string | null;
    }>(
      tx,
      `SELECT c.id, c.name, k.monthly_fee::float8 AS fee, k.due_day, k.starts_on::text AS starts_on, k.ends_on::text AS ends_on, k.notes
       FROM clients c LEFT JOIN client_contracts k ON k.client_id = c.id WHERE c.organization_id = $1 AND c.status <> 'archived' ORDER BY c.name`,
      [auth.organizationId],
    ),
  );
  return rows.map((r) => ({
    clientId: r.id,
    clientName: r.name,
    monthlyFee: r.fee,
    dueDay: r.due_day,
    startsOn: r.starts_on,
    endsOn: r.ends_on,
    notes: r.notes ?? "",
  }));
}

export const isoDate = (message: string) =>
  z
    .string()
    .trim()
    .refine(
      (v) => /^20\d{2}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T12:00:00Z`).toISOString().slice(0, 10) === v,
      message,
    );
/** "2,500" tanto pode ser dois reais e meio quanto dois mil e quinhentos: melhor perguntar. */
const ambiguous = (v: string | number) =>
  typeof v === "string" && /,\d{3,}\s*$/.test(v) && !v.includes(".") && v.split(",").length === 2;

export const money = (message: string) =>
  z
    .union([z.string(), z.number()])
    .refine((v) => !ambiguous(v), "Use no máximo duas casas depois da vírgula, como 2.500,00.")
    .transform((v) => parseAmount(v))
    .refine((v): v is number => v !== null && Number.isFinite(v) && v >= 0.01 && v < 100_000_000, message)
    .transform((v) => Math.round(v * 100) / 100);

const ContractSchema = z
  .object({
    monthlyFee: money("Informe o valor da mensalidade."),
    dueDay: z.coerce.number().int().min(1, "Use um dia de 1 a 31.").max(31, "Use um dia de 1 a 31."),
    startsOn: isoDate("Informe o começo do contrato."),
    endsOn: z.union([z.literal("").transform(() => null), isoDate("Data de fim inválida."), z.null()]).default(null),
    notes: z.string().trim().max(1000, "Use até 1.000 caracteres.").default(""),
  })
  .refine((c) => !c.endsOn || c.endsOn >= c.startsOn, {
    path: ["endsOn"],
    message: "O fim precisa ser depois do começo.",
  });

const ChargeSchema = z.object({
  clientId: z.string().uuid("Escolha o cliente."),
  description: z.string().trim().min(1, "Descreva a cobrança.").max(200, "Use até 200 caracteres."),
  amount: money("Informe o valor."),
  dueOn: isoDate("Informe o vencimento."),
});

const ExpenseSchema = z.object({
  clientId: z.union([z.literal("").transform(() => null), z.string().uuid(), z.null()]).default(null),
  description: z.string().trim().min(1, "Descreva a despesa.").max(200, "Use até 200 caracteres."),
  amount: money("Informe o valor."),
  month: z.string().refine(isMonth, "Mês inválido."),
  monthly: z.boolean().default(false),
});

type ContractRow = {
  client_id: string;
  organization_id: string;
  monthly_fee: string;
  due_day: number;
  starts_on: string;
  ends_on: string | null;
};
const CONTRACT = `SELECT k.client_id, k.organization_id, k.monthly_fee::text AS monthly_fee, k.due_day, k.starts_on::text AS starts_on, k.ends_on::text AS ends_on
  FROM client_contracts k JOIN clients c ON c.id = k.client_id AND c.status <> 'archived'`;

/** Cria a mensalidade deste mês e a do próximo, se ainda não existirem. Uma cancelada não volta. */
async function createDueCharges(tx: Queryable, contracts: ContractRow[], day: string): Promise<number> {
  let created = 0;
  for (const k of contracts)
    for (const month of [day.slice(0, 7), shiftMonth(day.slice(0, 7), 1)]) {
      const due = contractDue({ dueDay: k.due_day, startsOn: k.starts_on, endsOn: k.ends_on }, month);
      if (!due) continue;
      const r = await tx.query(
        `INSERT INTO client_charges (organization_id, client_id, month, description, amount, due_on)
         VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (client_id, month) DO NOTHING`,
        [
          k.organization_id,
          k.client_id,
          `${month}-01`,
          `Mensalidade de ${month.split("-").reverse().join("/")}`,
          k.monthly_fee,
          due,
        ],
      );
      created += r.rowCount ?? 0;
    }
  return created;
}

export async function saveContract(
  auth: AuthContext,
  clientId: string,
  raw: z.input<typeof ContractSchema>,
  now = new Date(),
  outer?: Tx,
): Promise<{ firstDue: string | null; fee: number }> {
  assertCan(auth.role, "finance.manage");
  const c = parseInput(ContractSchema, raw);
  const day = today(now);
  await joinTx(outer, userCtx(auth.userId), async (tx) => {
    await requireClient(tx, auth, clientId);
    await tx.query(
      `INSERT INTO client_contracts (client_id, organization_id, monthly_fee, due_day, starts_on, ends_on, notes, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (client_id) DO UPDATE SET monthly_fee = $3, due_day = $4, starts_on = $5, ends_on = $6, notes = $7, updated_by = $8, updated_at = now()`,
      [clientId, auth.organizationId, c.monthlyFee, c.dueDay, c.startsOn, c.endsOn, c.notes, auth.userId],
    );
    // As mensalidades que ainda vão vencer seguem o contrato novo; as pagas e as vencidas ficam como estão.
    await tx.query(
      "DELETE FROM client_charges WHERE client_id = $1 AND month IS NOT NULL AND paid_on IS NULL AND cancelled_at IS NULL AND due_on >= $2",
      [clientId, day],
    );
    await createDueCharges(tx, await many<ContractRow>(tx, `${CONTRACT} WHERE k.client_id = $1`, [clientId]), day);
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId,
      action: "finance.contract_saved",
      entityType: "client",
      entityId: clientId,
      metadata: { fee: c.monthlyFee, dueDay: c.dueDay, startsOn: c.startsOn, endsOn: c.endsOn },
    });
  });
  const from = (c.startsOn > day ? c.startsOn : day).slice(0, 7);
  const dues = [from, shiftMonth(from, 1)].map((m) => contractDue(c, m));
  return { firstDue: dues.find((d) => d !== null && d >= day) ?? null, fee: c.monthlyFee };
}

export async function addCharge(auth: AuthContext, raw: z.input<typeof ChargeSchema>, outer?: Tx): Promise<void> {
  assertCan(auth.role, "finance.manage");
  const c = parseInput(ChargeSchema, raw);
  await joinTx(outer, userCtx(auth.userId), async (tx) => {
    await requireClient(tx, auth, c.clientId);
    const row = await one<{ id: string }>(
      tx,
      "INSERT INTO client_charges (organization_id, client_id, description, amount, due_on, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id",
      [auth.organizationId, c.clientId, c.description, c.amount, c.dueOn, auth.userId],
    );
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId: c.clientId,
      action: "finance.charge_added",
      entityType: "client_charge",
      entityId: row.id,
      metadata: { title: c.description, amount: c.amount, dueOn: c.dueOn },
    });
  });
}

export type ChargeOp = "pagar" | "cancelar" | "reabrir";

/** Marca como paga (com a data em que o dinheiro entrou), cancela ou desfaz. */
export async function changeCharge(
  auth: AuthContext,
  id: string,
  op: ChargeOp,
  opts: { paidOn?: string } = {},
  now = new Date(),
): Promise<void> {
  assertCan(auth.role, "finance.manage");
  const paidOn =
    op === "pagar"
      ? parseInput(z.object({ paidOn: isoDate("Data inválida.") }), { paidOn: opts.paidOn || today(now) }).paidOn
      : null;
  if (paidOn && paidOn > today(now))
    throw new ValidationError("A data do pagamento não pode ser no futuro.", { paidOn: "Use hoje ou antes." });
  if (!z.string().uuid().safeParse(id).success) throw new NotFoundError("Cobrança não encontrada.");
  await withTx(userCtx(auth.userId), async (tx) => {
    const row = await maybeOne<{ client_id: string; description: string; amount: string; open: boolean }>(
      tx,
      "SELECT client_id, description, amount::text, paid_on IS NULL AND cancelled_at IS NULL AS open FROM client_charges WHERE id = $1 AND organization_id = $2 FOR UPDATE",
      [id, auth.organizationId],
    );
    if (!row) throw new NotFoundError("Cobrança não encontrada.");
    if (row.open === (op === "reabrir")) throw new ConflictError("Esta cobrança já mudou. Atualize a página.");
    await tx.query("UPDATE client_charges SET paid_on = $2, cancelled_at = CASE WHEN $3 THEN now() END WHERE id = $1", [
      id,
      paidOn,
      op === "cancelar",
    ]);
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId: row.client_id,
      action: {
        pagar: "finance.charge_paid",
        cancelar: "finance.charge_cancelled",
        reabrir: "finance.charge_reopened",
      }[op],
      entityType: "client_charge",
      entityId: id,
      metadata: { title: row.description, amount: Number(row.amount), ...(paidOn ? { paidOn } : {}) },
    });
  });
}

export async function addExpense(auth: AuthContext, raw: z.input<typeof ExpenseSchema>): Promise<void> {
  assertCan(auth.role, "finance.manage");
  const x = parseInput(ExpenseSchema, raw);
  await withTx(userCtx(auth.userId), async (tx) => {
    if (x.clientId) await requireClient(tx, auth, x.clientId);
    const row = await one<{ id: string }>(
      tx,
      "INSERT INTO agency_expenses (organization_id, client_id, description, amount, starts_month, ends_month, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id",
      [
        auth.organizationId,
        x.clientId,
        x.description,
        x.amount,
        `${x.month}-01`,
        x.monthly ? null : `${x.month}-01`,
        auth.userId,
      ],
    );
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId: x.clientId,
      action: "finance.expense_added",
      entityType: "agency_expense",
      entityId: row.id,
      metadata: { title: x.description, amount: x.amount, monthly: x.monthly },
    });
  });
}

/**
 * Tira a despesa a partir do mês visto. Uma despesa mensal que já contou em
 * meses anteriores termina no mês anterior, sem mudar o passado.
 */
export async function removeExpense(auth: AuthContext, id: string, month: string): Promise<void> {
  assertCan(auth.role, "finance.manage");
  if (!z.string().uuid().safeParse(id).success || !isMonth(month)) throw new NotFoundError("Despesa não encontrada.");
  await withTx(userCtx(auth.userId), async (tx) => {
    const row = await maybeOne<{ client_id: string | null; description: string; past: boolean }>(
      tx,
      "SELECT client_id, description, starts_month < $3::date AS past FROM agency_expenses WHERE id = $1 AND organization_id = $2 FOR UPDATE",
      [id, auth.organizationId, `${month}-01`],
    );
    if (!row) throw new NotFoundError("Despesa não encontrada.");
    if (row.past)
      await tx.query("UPDATE agency_expenses SET ends_month = $2 WHERE id = $1", [id, `${shiftMonth(month, -1)}-01`]);
    else await tx.query("DELETE FROM agency_expenses WHERE id = $1", [id]);
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId: row.client_id,
      action: "finance.expense_removed",
      entityType: "agency_expense",
      entityId: id,
      metadata: { title: row.description, month },
    });
  });
}

/** Cotação usada para somar os custos de IA, que são em dólar. Vazio: ficam fora da margem. */
export async function saveUsdRate(auth: AuthContext, raw: string): Promise<void> {
  assertCan(auth.role, "finance.manage");
  const rate = parseAmount(raw);
  if (rate !== null && !(rate >= 1 && rate <= 50))
    throw new ValidationError("Informe quantos reais vale um dólar, como 5,40.", { usdBrl: "Cotação inválida." });
  await withTx(userCtx(auth.userId), (tx) =>
    tx.query(
      `INSERT INTO finance_settings (organization_id, usd_brl) VALUES ($1, $2)
       ON CONFLICT (organization_id) DO UPDATE SET usd_brl = $2, updated_at = now()`,
      [auth.organizationId, rate],
    ),
  );
}

/** Cobranças vencidas, para o número no menu. */
export async function overdueCount(auth: AuthContext, now = new Date()): Promise<number> {
  if (!can(auth.role, "finance.view")) return 0;
  return withTx(
    userCtx(auth.userId),
    async (tx) =>
      (
        await one<{ n: number }>(
          tx,
          "SELECT count(*)::int AS n FROM client_charges WHERE organization_id = $1 AND paid_on IS NULL AND cancelled_at IS NULL AND due_on < $2",
          [auth.organizationId, today(now)],
        )
      ).n,
  );
}

/** Todo dia: cria as mensalidades que faltam e avisa a administração do que vence em breve ou venceu. */
export async function runFinance(now = new Date()): Promise<Record<string, unknown>> {
  const day = today(now);
  const { created, due } = await withTx(systemCtx("finance.daily"), async (tx) => {
    const created = await createDueCharges(tx, await many<ContractRow>(tx, CONTRACT), day);
    const due = await many<ChargeRow & { organization_id: string }>(
      tx,
      `UPDATE client_charges h SET warned_due = true, warned_overdue = h.due_on < $1::date FROM clients c
       WHERE c.id = h.client_id AND c.status <> 'archived' AND h.paid_on IS NULL AND h.cancelled_at IS NULL
         AND ((h.due_on < $1::date AND NOT h.warned_overdue) OR (h.due_on >= $1::date AND h.due_on <= $1::date + $2::int AND NOT h.warned_due))
       RETURNING h.organization_id, h.id, h.client_id, c.name AS client_name, h.description, h.amount::float8 AS amount, h.due_on::text AS due_on, h.paid_on::text AS paid_on, false AS cancelled`,
      [day, WARN_DAYS],
    );
    return { created, due };
  });
  for (const organizationId of new Set(due.map((d) => d.organization_id))) {
    const admins = await withTx(systemCtx("finance.admins"), (tx) =>
      many<{ user_id: string }>(
        tx,
        "SELECT user_id FROM memberships WHERE organization_id = $1 AND deactivated_at IS NULL AND role IN ('owner', 'admin')",
        [organizationId],
      ),
    );
    const mine = due.filter((d) => d.organization_id === organizationId).sort((a, b) => (a.due_on < b.due_on ? -1 : 1));
    const late = mine.filter((d) => d.due_on < day);
    const soon = mine.length - late.length;
    await notifyUsers(
      organizationId,
      admins.map((a) => a.user_id),
      {
        kind: "finance.due",
        title: [
          late.length ? plural(late.length, "cobrança venceu", "cobranças venceram") : "",
          soon ? `${plural(soon, "cobrança vence", "cobranças vencem")} em até ${WARN_DAYS} dias` : "",
        ]
          .filter(Boolean)
          .join(" e "),
        body: mine
          .slice(0, 5)
          .map((d) => `${d.client_name}: ${formatBrl(d.amount)}, ${shortDate(d.due_on)}`)
          .join(" · "),
        href: "/financeiro",
      },
    );
  }
  return { created, warned: due.length };
}
