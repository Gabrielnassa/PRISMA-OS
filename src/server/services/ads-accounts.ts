import { z } from "zod";
import { many, maybeOne, one, pgErrorCode, systemCtx, userCtx, withTx } from "../db";
import type { AuthContext } from "../auth/types";
import { assertCan } from "../authz/permissions";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import { ThresholdsSchema, DEFAULT_THRESHOLDS, type AdGoal, type Thresholds } from "@/lib/ads/goals";
import type { Pacing } from "@/lib/ads/pacing";
import { RESULT_TYPES } from "@/lib/ads/results";
import type { AdPlatform } from "@/lib/ads/platforms";
import { loadGoals, loadPacing } from "./ads-data";
import { audit, userActor } from "./audit";
import { requireClient } from "./clients";
import { listAvailableAccounts } from "./ads-connections";
import { WRITE_SCOPE } from "../integrations/meta-ads";
import { enqueueFirstSync } from "./ads-sync";
import { diagnoseAccount } from "./ads-diagnoses";

/** Contas de anúncios de cada cliente, a meta e o ritmo da verba do mês. */

export type SyncStatus = "pending" | "syncing" | "ok" | "error";

export interface AdAccount {
  id: string;
  clientId: string;
  platform: AdPlatform;
  externalId: string;
  name: string;
  currency: string;
  timezone: string;
  isDemo: boolean;
  /** Tem uma conexão funcionando para ler esta conta. */
  connected: boolean;
  /** A conexão também pode mudar campanhas. */
  canChange: boolean;
  syncStatus: SyncStatus;
  lastSyncedAt: string | null;
  lastError: string | null;
}

type AccountRow = {
  id: string;
  client_id: string;
  platform: AdPlatform;
  external_id: string;
  name: string;
  currency: string;
  timezone: string;
  is_demo: boolean;
  connection_id: string | null;
  sync_status: SyncStatus;
  last_synced_at: Date | null;
  last_error: string | null;
};

/** Contas visíveis para a pessoa (RLS). A situação da conexão vem do contexto de sistema, só como sim ou não. */
export async function listAdAccounts(auth: AuthContext, clientId?: string): Promise<AdAccount[]> {
  assertCan(auth.role, "ads.view");
  const rows = await withTx(userCtx(auth.userId), async (tx) => {
    if (clientId) await requireClient(tx, auth, clientId);
    return many<AccountRow>(
      tx,
      `SELECT a.id, a.client_id, a.platform, a.external_id, a.name, a.currency, a.timezone, a.is_demo, a.connection_id, a.sync_status, a.last_synced_at, a.last_error
       FROM ad_accounts a JOIN clients c ON c.id = a.client_id
       WHERE a.organization_id = $1 AND ($2::uuid IS NULL OR a.client_id = $2) AND ($2::uuid IS NOT NULL OR c.status <> 'archived')
       ORDER BY lower(a.name), a.external_id`,
      [auth.organizationId, clientId ?? null],
    );
  });
  const active = new Map(
    (
      await withTx(systemCtx("ads.connection_state"), (tx) =>
        many<{ id: string; scopes: string[] }>(
          tx,
          "SELECT id, scopes FROM ad_connections WHERE organization_id = $1 AND status = 'active'",
          [auth.organizationId],
        ),
      )
    ).map((r) => [r.id, r.scopes]),
  );
  return rows.map((r) => ({
    id: r.id,
    clientId: r.client_id,
    platform: r.platform,
    externalId: r.external_id,
    name: r.name,
    currency: r.currency,
    timezone: r.timezone,
    isDemo: r.is_demo,
    connected: r.connection_id !== null && active.has(r.connection_id),
    canChange: r.platform === "meta" && Boolean(r.connection_id && active.get(r.connection_id)?.includes(WRITE_SCOPE)),
    syncStatus: r.sync_status,
    lastSyncedAt: r.last_synced_at?.toISOString() ?? null,
    lastError: r.last_error,
  }));
}

/** Liga uma conta de anúncios a um cliente e começa a primeira leitura (90 dias). */
export async function linkAdAccount(
  auth: AuthContext,
  clientId: string,
  externalId: string,
  platform: AdPlatform = "meta",
): Promise<{ accountId: string }> {
  assertCan(auth.role, "ads.manage");
  const account = (await listAvailableAccounts(auth)).find(
    (a) => a.externalId === externalId && a.platform === platform,
  );
  if (!account) throw new ValidationError("Escolha uma conta da lista. Se ela não aparece, já é de outro cliente.");
  return withTx(userCtx(auth.userId), async (tx) => {
    const client = await requireClient(tx, auth, clientId);
    if (client.status === "archived") throw new ConflictError("Cliente arquivado.");
    let row: { id: string };
    try {
      row = await one<{ id: string }>(
        tx,
        `INSERT INTO ad_accounts (organization_id, client_id, connection_id, platform, external_id, name, currency, timezone, linked_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [
          auth.organizationId,
          clientId,
          account.connectionId,
          account.platform,
          account.externalId,
          account.name.slice(0, 300),
          account.currency,
          account.timezone.slice(0, 100),
          auth.userId,
        ],
      );
    } catch (err) {
      if (pgErrorCode(err) === "23505") throw new ConflictError("Esta conta de anúncios já é de outro cliente.");
      throw err;
    }
    await enqueueFirstSync(tx, {
      organizationId: auth.organizationId,
      clientId,
      accountId: row.id,
      userId: auth.userId,
    });
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId,
      action: "ads.account_linked",
      entityType: "ad_account",
      entityId: row.id,
      metadata: { platform, account: account.name, externalId: account.externalId },
    });
    return { accountId: row.id };
  });
}

/** Desliga a conta: campanhas, números e diagnósticos dela saem do sistema (na plataforma nada muda). */
export async function unlinkAdAccount(auth: AuthContext, accountId: string): Promise<{ clientId: string }> {
  assertCan(auth.role, "ads.manage");
  if (!z.string().uuid().safeParse(accountId).success) throw new NotFoundError("Conta de anúncios não encontrada.");
  return withTx(userCtx(auth.userId), async (tx) => {
    const row = await maybeOne<{ client_id: string; name: string; external_id: string }>(
      tx,
      "DELETE FROM ad_accounts WHERE id = $1 AND organization_id = $2 RETURNING client_id, name, external_id",
      [accountId, auth.organizationId],
    );
    if (!row) throw new NotFoundError("Conta de anúncios não encontrada.");
    // Leituras ainda na fila não têm mais o que ler (e travariam a exclusão do cliente).
    await tx.query(
      "UPDATE jobs SET status = 'cancelled', finished_at = now() WHERE organization_id = $1 AND client_id = $2 AND type = 'ads.sync' AND status = 'queued' AND payload->>'accountId' = $3",
      [auth.organizationId, row.client_id, accountId],
    );
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId: row.client_id,
      action: "ads.account_unlinked",
      entityType: "ad_account",
      entityId: accountId,
      metadata: { account: row.name, externalId: row.external_id },
    });
    return { clientId: row.client_id };
  });
}

// ---------------------------------------------------------------------------
// Metas
// ---------------------------------------------------------------------------

export interface ClientAdGoals extends AdGoal {
  thresholds: Thresholds;
  updatedAt: string | null;
}

export async function getAdGoals(auth: AuthContext, clientId: string): Promise<ClientAdGoals | null> {
  assertCan(auth.role, "ads.view");
  return withTx(userCtx(auth.userId), async (tx) => {
    await requireClient(tx, auth, clientId);
    const g = await loadGoals(tx, clientId);
    return g.goal ? { ...g.goal, thresholds: g.thresholds, updatedAt: g.updatedAt } : null;
  });
}

/** Aceita "1.234,56", "1234,56" e "1234.56"; vazio é "sem meta". */
export function parseAmount(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "number") return raw;
  const s = raw.replace(/[^\d.,-]/g, "");
  if (!s) return null;
  const normalized = s.includes(",")
    ? s.replace(/\./g, "").replace(",", ".")
    : /^\d{1,3}(\.\d{3})+$/.test(s)
      ? s.replace(/\./g, "")
      : s;
  const n = Number(normalized);
  return Number.isFinite(n) ? n : NaN;
}

const amount = (label: string, max: number) =>
  z
    .union([z.string(), z.number(), z.null()])
    .optional()
    .transform(parseAmount)
    .refine((v) => v === null || (v > 0 && v <= max), `${label}: informe um valor maior que zero.`);

const GoalsSchema = z
  .object({
    resultType: z.enum(RESULT_TYPES, "Escolha o resultado que o cliente busca."),
    currency: z
      .string()
      .trim()
      .regex(/^[A-Z]{3}$/, "Moeda inválida."),
    targetCostPerResult: amount("Custo por resultado", 1_000_000),
    targetRoas: amount("ROAS", 1000),
    monthlyBudget: amount("Verba do mês", 100_000_000),
    thresholds: z.record(z.string(), z.unknown()).default({}),
  })
  .refine((g) => g.targetRoas === null || g.resultType === "purchase", {
    path: ["targetRoas"],
    message: "ROAS só vale quando o resultado é compra.",
  });
export type SaveGoalsInput = z.input<typeof GoalsSchema>;

/** Salva a meta e recalcula os vereditos na hora (sem falar com a Meta). */
export async function saveAdGoals(auth: AuthContext, clientId: string, raw: SaveGoalsInput): Promise<void> {
  assertCan(auth.role, "ads.manage");
  const parsed = GoalsSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw new ValidationError(issue.message, { [String(issue.path[0] ?? "resultType")]: issue.message });
  }
  const g = parsed.data;
  // Guarda só o que difere do padrão: se o padrão mudar um dia, quem não mexeu acompanha.
  const thresholds: Record<string, number> = {};
  for (const key of Object.keys(DEFAULT_THRESHOLDS) as Array<keyof Thresholds>) {
    const value = g.thresholds[key];
    if (value === undefined || value === null || value === "") continue;
    const r = ThresholdsSchema.shape[key].safeParse(typeof value === "string" ? value.replace(",", ".") : value);
    if (!r.success)
      throw new ValidationError("Revise as regras do veredito: há um valor fora do limite.", {
        [key]: "Valor fora do limite.",
      });
    if (r.data !== DEFAULT_THRESHOLDS[key]) thresholds[key] = r.data;
  }
  const accounts = await withTx(userCtx(auth.userId), async (tx) => {
    await requireClient(tx, auth, clientId);
    await tx.query(
      `INSERT INTO client_ad_goals (client_id, organization_id, result_type, currency, target_cost_per_result, target_roas, monthly_budget, thresholds, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (client_id) DO UPDATE SET result_type = EXCLUDED.result_type, currency = EXCLUDED.currency,
         target_cost_per_result = EXCLUDED.target_cost_per_result, target_roas = EXCLUDED.target_roas, monthly_budget = EXCLUDED.monthly_budget,
         thresholds = EXCLUDED.thresholds, updated_by = EXCLUDED.updated_by`,
      [
        clientId,
        auth.organizationId,
        g.resultType,
        g.currency,
        g.targetCostPerResult,
        g.targetRoas,
        g.monthlyBudget,
        JSON.stringify(thresholds),
        auth.userId,
      ],
    );
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId,
      action: "ads.goals_updated",
      entityType: "client_ad_goals",
      entityId: clientId,
      metadata: {
        resultType: g.resultType,
        currency: g.currency,
        targetCostPerResult: g.targetCostPerResult,
        targetRoas: g.targetRoas,
        monthlyBudget: g.monthlyBudget,
        thresholds,
      },
    });
    return many<{ id: string }>(tx, "SELECT id FROM ad_accounts WHERE client_id = $1", [clientId]);
  });
  for (const a of accounts) await diagnoseAccount(a.id);
}

// ---------------------------------------------------------------------------
// Verba do mês
// ---------------------------------------------------------------------------

/** Ritmo da verba do mês do cliente; nulo sem verba definida ou sem conta na moeda da meta. */
export async function getAdPacing(auth: AuthContext, clientId: string, now = new Date()): Promise<Pacing | null> {
  assertCan(auth.role, "ads.view");
  return withTx(userCtx(auth.userId), async (tx) => {
    await requireClient(tx, auth, clientId);
    return loadPacing(tx, clientId, now);
  });
}
