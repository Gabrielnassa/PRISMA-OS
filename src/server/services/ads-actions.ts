import { z } from "zod";
import { many, maybeOne, one, pgErrorCode, systemCtx, userCtx, withTx } from "../db";
import type { AuthContext } from "../auth/types";
import { assertCan, can } from "../authz/permissions";
import { ConflictError, IntegrationError, NotFoundError, toUserMessage, ValidationError } from "../errors";
import type { AdLevel } from "../integrations/ads-reader";
import { PLATFORM_INFO, type AdPlatform } from "@/lib/ads/platforms";
import { WRITE_SCOPE, type EntityState, type MetaAdsClient } from "../integrations/meta-ads";
import { addDays, dateInTimeZone } from "@/lib/ads/dates";
import { formatMoney } from "@/lib/ads/format";
import { IMPACT_DAYS, impactOf, type Impact } from "@/lib/ads/impact";
import { budgetFromApi, budgetToApi } from "@/lib/ads/results";
import { MAX_BUDGET_CHANGE_PCT } from "@/lib/ads/verdict";
import { parseAmount } from "./ads-accounts";
import { connectionClient, markAdsReconnect } from "./ads-connections";
import { loadDays } from "./ads-data";
import { audit, userActor } from "./audit";
import { notifyAdActionDecided, notifyAdActionRequested } from "./notifications";

/**
 * Mudanças em campanhas da Meta: pausar, religar e verba diária. Alguém da
 * equipe pede; a administração aprova; só então a Meta é alterada. Antes de
 * aplicar, o estado atual é lido de novo (se mudou desde o pedido, nada é
 * feito) e, depois, conferido. Sem resposta clara da Meta, a mudança fica "a
 * conferir" em vez de ser repetida às cegas.
 */

export const AD_ACTION_KINDS = ["pause", "resume", "budget"] as const;
export type AdActionKind = (typeof AD_ACTION_KINDS)[number];
export type AdActionStatus = "pending" | "running" | "done" | "failed" | "rejected" | "unknown";

/** Uma execução interrompida (servidor reiniciado) pode ser conferida depois deste prazo. */
const STUCK_MINUTES = 5;

export interface AdAction {
  id: string;
  clientId: string;
  clientName: string;
  campaignId: string;
  level: AdLevel;
  entityName: string;
  kind: AdActionKind;
  status: AdActionStatus;
  /** "Reduzir a verba diária de R$ 50,00 para R$ 40,00". */
  summary: string;
  currency: string;
  reason: string;
  error: string | null;
  requestedByName: string | null;
  requestedAt: string;
  decidedByName: string | null;
  decidedAt: string | null;
  /** Dá para perguntar à Meta como ficou. */
  canCheck: boolean;
  impact: Impact | null;
}

type Row = {
  id: string;
  organization_id: string;
  client_id: string;
  client_name: string;
  entity_id: string;
  campaign_id: string;
  level: AdLevel;
  external_id: string;
  entity_name: string;
  kind: AdActionKind;
  status: AdActionStatus;
  before_status: string;
  before_budget: number | null;
  new_budget: number | null;
  reason: string;
  error: string | null;
  requested_by: string | null;
  requested_by_name: string | null;
  requested_at: Date;
  decided_by_name: string | null;
  decided_at: Date | null;
  finished_at: Date | null;
  stuck: boolean;
  currency: string;
  timezone: string;
  account_external_id: string;
  connection_id: string | null;
};

const SELECT = `SELECT x.id, x.organization_id, x.client_id, c.name AS client_name, x.entity_id, coalesce(p2.id, p1.id, e.id) AS campaign_id, e.level, e.external_id,
       e.name AS entity_name, x.kind, x.status, x.before_status, x.before_budget::float8 AS before_budget, x.new_budget::float8 AS new_budget, x.reason, x.error,
       x.requested_by, r.name AS requested_by_name, x.requested_at, d.name AS decided_by_name, x.decided_at, x.finished_at,
       (x.status = 'running' AND x.decided_at < now() - interval '${STUCK_MINUTES} minutes') AS stuck,
       a.currency, a.timezone, a.external_id AS account_external_id, a.connection_id
  FROM ad_actions x JOIN clients c ON c.id = x.client_id JOIN ad_entities e ON e.id = x.entity_id JOIN ad_accounts a ON a.id = e.ad_account_id
  LEFT JOIN ad_entities p1 ON p1.id = e.parent_id LEFT JOIN ad_entities p2 ON p2.id = p1.parent_id
  LEFT JOIN users r ON r.id = x.requested_by LEFT JOIN users d ON d.id = x.decided_by`;

const LEVEL: Record<AdLevel, string> = { campaign: "a campanha", adset: "o conjunto", ad: "o anúncio" };

function describe(r: Pick<Row, "kind" | "level" | "before_budget" | "new_budget" | "currency">): string {
  if (r.kind === "pause") return `Pausar ${LEVEL[r.level]}`;
  if (r.kind === "resume") return `Religar ${LEVEL[r.level]}`;
  const verb = r.new_budget! < r.before_budget! ? "Reduzir" : "Aumentar";
  return `${verb} a verba diária de ${formatMoney(r.before_budget, r.currency)} para ${formatMoney(r.new_budget, r.currency)}`;
}

/** Mudanças de uma campanha (com o que está dentro dela) ou as que esperam decisão ou conferência. */
export async function listAdActions(
  auth: AuthContext,
  filter: { campaignId: string } | { open: true; clientId?: string },
  now = new Date(),
): Promise<AdAction[]> {
  assertCan(auth.role, "ads.view");
  return withTx(userCtx(auth.userId), async (tx) => {
    const rows =
      "campaignId" in filter
        ? await many<Row>(
            tx,
            `${SELECT} WHERE x.organization_id = $1 AND $2 IN (e.id, p1.id, p2.id) ORDER BY x.requested_at DESC LIMIT 20`,
            [auth.organizationId, filter.campaignId],
          )
        : await many<Row>(
            tx,
            `${SELECT} WHERE x.organization_id = $1 AND x.status IN ('pending', 'running', 'unknown') AND c.status <> 'archived' AND ($2::uuid IS NULL OR x.client_id = $2)
             ORDER BY x.requested_at LIMIT 50`,
            [auth.organizationId, filter.clientId ?? null],
          );
    const done = rows.filter((r) => r.status === "done" && r.finished_at);
    const changedOn = (r: Row) => dateInTimeZone(r.finished_at!, r.timezone);
    const since = done.map((r) => addDays(changedOn(r), -IMPACT_DAYS)).sort()[0];
    const days = since ? await loadDays(tx, [...new Set(done.map((r) => r.entity_id))], since) : null;
    return rows.map((r) => ({
      id: r.id,
      clientId: r.client_id,
      clientName: r.client_name,
      campaignId: r.campaign_id,
      level: r.level,
      entityName: r.entity_name,
      kind: r.kind,
      status: r.status,
      summary: describe(r),
      currency: r.currency,
      reason: r.reason,
      error: r.error,
      requestedByName: r.requested_by_name,
      requestedAt: r.requested_at.toISOString(),
      decidedByName: r.decided_by_name,
      decidedAt: r.decided_at?.toISOString() ?? null,
      canCheck: r.status === "unknown" || r.stuck,
      impact:
        days && r.status === "done" && r.finished_at
          ? impactOf(days.get(r.entity_id)!.days, changedOn(r), dateInTimeZone(now, r.timezone))
          : null,
    }));
  });
}

const RequestSchema = z.object({
  entityId: z.string().uuid("Escolha o que mudar."),
  kind: z.enum(AD_ACTION_KINDS, { message: "Escolha o que fazer." }),
  dailyBudget: z.union([z.string(), z.number()]).nullish(),
  reason: z.string().trim().max(500, "Use até 500 caracteres.").default(""),
});

/** Limites de uma mudança de verba, em valor. Usado pela tela e conferido aqui com o valor atual da Meta. */
const budgetLimits = (current: number) => ({
  min: Math.ceil(current * (100 - MAX_BUDGET_CHANGE_PCT)) / 100,
  max: Math.floor(current * (100 + MAX_BUDGET_CHANGE_PCT)) / 100,
});

/** Registra o pedido, com o estado atual lido na Meta. Quem administra pode aplicar na mesma hora com `apply`. */
export async function requestAdAction(
  auth: AuthContext,
  input: z.input<typeof RequestSchema>,
  opts: { apply?: boolean } = {},
): Promise<{ id: string; message: string }> {
  assertCan(auth.role, "ads.manage");
  if (opts.apply) assertCan(auth.role, "ads.approve");
  const v = RequestSchema.safeParse(input);
  if (!v.success) throw new ValidationError(v.error.issues[0]!.message);
  const { entityId, kind, reason } = v.data;
  const e = await withTx(userCtx(auth.userId), (tx) =>
    maybeOne<{
      client_id: string;
      client_name: string;
      archived: boolean;
      level: AdLevel;
      name: string;
      external_id: string;
      currency: string;
      is_demo: boolean;
      platform: AdPlatform;
      connection_id: string | null;
      account_external_id: string;
      recent_budget: boolean;
    }>(
      tx,
      `SELECT e.client_id, c.name AS client_name, c.status = 'archived' AS archived, e.level, e.name, e.external_id, a.currency, a.is_demo, a.platform, a.connection_id, a.external_id AS account_external_id,
              EXISTS (SELECT 1 FROM ad_actions x WHERE x.entity_id = e.id AND x.kind = 'budget' AND x.status = 'done' AND x.finished_at > now() - interval '24 hours') AS recent_budget
       FROM ad_entities e JOIN ad_accounts a ON a.id = e.ad_account_id JOIN clients c ON c.id = e.client_id
       WHERE e.id = $1 AND e.organization_id = $2`,
      [entityId, auth.organizationId],
    ),
  );
  if (!e) throw new NotFoundError("Campanha não encontrada.");
  if (e.archived) throw new ConflictError("Cliente arquivado.");
  if (e.platform !== "meta") throw new ConflictError(readOnlyMessage(e.platform));
  if (e.is_demo) throw new ConflictError("Estes são dados de demonstração: não há campanha na Meta para mudar.");
  if (!e.connection_id) throw new ConflictError("Esta conta de anúncios está sem conexão com a Meta.");
  const now = await withMeta(auth.organizationId, e.connection_id, (client) => readState(client, e));
  const budget = budgetFromApi(now.dailyBudget, e.currency);
  let newBudget: number | null = null;
  if (kind === "budget") {
    if (budget === null)
      throw new ValidationError(
        "Aqui não há verba diária na Meta. Ela pode estar na campanha, no conjunto, ou ser uma verba total.",
      );
    const amount = parseAmount(v.data.dailyBudget);
    if (amount === null || !Number.isFinite(amount) || amount <= 0)
      throw new ValidationError("Informe a nova verba diária.", { dailyBudget: "Informe um valor." });
    newBudget = budgetFromApi(budgetToApi(amount, e.currency), e.currency)!;
    const { min, max } = budgetLimits(budget);
    if (newBudget === budget) throw new ValidationError("A verba diária já é essa.");
    if (newBudget < min || newBudget > max)
      throw new ValidationError(
        `A verba atual é ${formatMoney(budget, e.currency)}. Mude até ${MAX_BUDGET_CHANGE_PCT}% por vez: entre ${formatMoney(min, e.currency)} e ${formatMoney(max, e.currency)}. Acima disso o conjunto volta para o aprendizado.`,
        { dailyBudget: "Fora do limite." },
      );
    if (e.recent_budget)
      throw new ConflictError("A verba já mudou nas últimas 24 horas. Espere um dia para ver o efeito.");
  } else if (now.status === target(kind))
    throw new ConflictError(kind === "pause" ? "Já está pausada na Meta." : "Já está ligada na Meta.");
  else if (!["ACTIVE", "PAUSED"].includes(now.status))
    throw new ConflictError("Está arquivada ou excluída na Meta e não pode ser religada por aqui.");

  let id: string;
  try {
    id = await withTx(userCtx(auth.userId), async (tx) => {
      const row = await one<{ id: string }>(
        tx,
        `INSERT INTO ad_actions (organization_id, client_id, entity_id, kind, before_status, before_budget, new_budget, reason, requested_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [auth.organizationId, e.client_id, entityId, kind, now.status, budget, newBudget, reason, auth.userId],
      );
      await audit(tx, userActor(auth), {
        organizationId: auth.organizationId,
        clientId: e.client_id,
        action: "ads.change_requested",
        entityType: "ad_action",
        entityId: row.id,
        metadata: { title: e.name, kind, before: budget, after: newBudget, note: reason },
      });
      return row.id;
    });
  } catch (err) {
    if (pgErrorCode(err) === "23505")
      throw new ConflictError("Já existe uma mudança em andamento aqui. Decida ou confira essa antes.");
    throw err;
  }
  if (opts.apply) return { id, ...(await decideAdAction(auth, id, "approve")) };
  const summary = describe({
    kind,
    level: e.level,
    before_budget: budget,
    new_budget: newBudget,
    currency: e.currency,
  });
  await notifyAdActionRequested({
    organizationId: auth.organizationId,
    requestedBy: auth.userId,
    requestedByName: auth.userName,
    clientName: e.client_name,
    name: e.name,
    summary,
    reason,
  });
  return { id, message: "Pedido enviado. A mudança só acontece depois da aprovação da administração." };
}

async function load(auth: AuthContext, id: string): Promise<Row> {
  const row = z.string().uuid().safeParse(id).success
    ? await withTx(userCtx(auth.userId), (tx) =>
        maybeOne<Row>(tx, `${SELECT} WHERE x.id = $1 AND x.organization_id = $2`, [id, auth.organizationId]),
      )
    : null;
  if (!row) throw new NotFoundError("Mudança não encontrada.");
  return row;
}

export async function decideAdAction(
  auth: AuthContext,
  id: string,
  decision: "approve" | "reject",
): Promise<{ message: string }> {
  assertCan(auth.role, "ads.approve");
  const row = await load(auth, id);
  await withTx(systemCtx("ads.action_decide"), async (tx) => {
    // Só uma decisão vence: dois cliques ou duas pessoas não aplicam duas vezes.
    const won = await tx.query(
      `UPDATE ad_actions SET status = $2, decided_by = $3, decided_at = now(), finished_at = CASE WHEN $2 = 'rejected' THEN now() END WHERE id = $1 AND status = 'pending'`,
      [id, decision === "approve" ? "running" : "rejected", auth.userId],
    );
    if (won.rowCount === 0) throw new ConflictError("Esta mudança já foi decidida.");
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      clientId: row.client_id,
      action: decision === "approve" ? "ads.change_approved" : "ads.change_rejected",
      entityType: "ad_action",
      entityId: id,
      metadata: { title: row.entity_name, kind: row.kind, before: row.before_budget, after: row.new_budget },
    });
  });
  const result = decision === "approve" ? await apply(auth, row) : { message: "Mudança recusada. Nada foi alterado." };
  if (row.requested_by && row.requested_by !== auth.userId)
    await notifyAdActionDecided({
      organizationId: auth.organizationId,
      requestedBy: row.requested_by,
      campaignId: row.campaign_id,
      name: row.entity_name,
      summary: describe(row),
      result: result.message,
    });
  if ("error" in result) throw new IntegrationError(result.message, false, { providerCode: "ad_action" });
  return result;
}

/** Pergunta à Meta como ficou uma mudança sem resposta clara. Nunca envia de novo. */
export async function checkAdAction(auth: AuthContext, id: string): Promise<{ message: string }> {
  assertCan(auth.role, "ads.approve");
  const row = await load(auth, id);
  if (row.status !== "unknown" && !row.stuck) throw new ConflictError("Esta mudança não precisa de conferência.");
  const now = await withMeta(row.organization_id, row.connection_id, (client) => readState(client, rowTarget(row)));
  if (reached(row, now)) return finish(auth, row, "done", now);
  return finish(auth, row, "failed", now, "A mudança não entrou na Meta. Se ainda fizer sentido, peça de novo.");
}

const target = (kind: AdActionKind) => (kind === "pause" ? "PAUSED" : "ACTIVE");

const reached = (r: Row, s: EntityState) =>
  r.kind === "budget" ? budgetFromApi(s.dailyBudget, r.currency) === r.new_budget : s.status === target(r.kind);

const unchanged = (r: Row, s: EntityState) =>
  r.kind === "budget" ? budgetFromApi(s.dailyBudget, r.currency) === r.before_budget : s.status === r.before_status;

/** Google Ads e TikTok Ads são só leitura no PRISMA. */
const readOnlyMessage = (p: AdPlatform) =>
  `As campanhas ${PLATFORM_INFO[p].of} são só para leitura aqui. Faça a mudança em ${PLATFORM_INFO[p].name}.`;

const rowTarget = (r: Row) => ({
  external_id: r.external_id,
  level: r.level,
  account_external_id: r.account_external_id,
});

async function readState(
  client: MetaAdsClient,
  t: { external_id: string; level: AdLevel; account_external_id: string },
): Promise<EntityState> {
  const s = await client.entityState(t.external_id, t.level);
  if (s.accountId !== t.account_external_id)
    throw new ConflictError("Esta campanha não é mais da conta de anúncios ligada ao cliente.");
  return s;
}

/** Abre a conexão, exige a permissão de mudança e marca a reconexão se o token caiu. */
export async function withMeta<T>(
  organizationId: string,
  connectionId: string | null,
  fn: (client: MetaAdsClient) => Promise<T>,
): Promise<T> {
  if (!connectionId) throw new ConflictError("Esta conta de anúncios está sem conexão com a Meta.");
  const { meta: client, platform, scopes } = await connectionClient(organizationId, connectionId);
  if (!client) throw new ConflictError(readOnlyMessage(platform));
  if (!scopes.includes(WRITE_SCOPE))
    throw new ConflictError(
      "A conexão com a Meta é só de leitura. A administração pode liberar mudanças em Integrações, Meta Ads.",
    );
  try {
    return await fn(client);
  } catch (err) {
    if (err instanceof IntegrationError && err.code === "token_invalid")
      await markAdsReconnect(organizationId, connectionId, err.message);
    throw err;
  }
}

async function apply(auth: AuthContext, row: Row): Promise<{ message: string; error?: true }> {
  let sent = false;
  let accepted = false;
  try {
    const now = await withMeta(row.organization_id, row.connection_id, async (client) => {
      const before = await readState(client, rowTarget(row));
      if (reached(row, before)) return before;
      if (!unchanged(row, before))
        throw new ConflictError("A campanha mudou na Meta depois do pedido. Nada foi alterado; peça de novo.");
      sent = true;
      await client.updateEntity(
        row.external_id,
        row.kind === "budget"
          ? { daily_budget: budgetToApi(row.new_budget!, row.currency) }
          : { status: target(row.kind) },
      );
      accepted = true;
      return readState(client, rowTarget(row));
    });
    if (reached(row, now)) return finish(auth, row, "done", now);
    return {
      ...(await finish(auth, row, "unknown", now, "A Meta aceitou, mas ainda mostra o valor antigo.")),
      error: true,
    };
  } catch (err) {
    // Depois do envio, só uma recusa explícita da Meta garante que nada mudou.
    const refused = !accepted && err instanceof IntegrationError && !err.retryable;
    const status = sent && !refused ? "unknown" : "failed";
    const why = toUserMessage(err);
    return { ...(await finish(auth, row, status, null, why)), error: true };
  }
}

async function finish(
  auth: AuthContext,
  row: Row,
  status: "done" | "failed" | "unknown",
  now: EntityState | null,
  error?: string,
): Promise<{ message: string }> {
  await withTx(systemCtx("ads.action_finish"), async (tx) => {
    await tx.query("UPDATE ad_actions SET status = $2, finished_at = now(), error = $3 WHERE id = $1", [
      row.id,
      status,
      error?.slice(0, 1000) ?? null,
    ]);
    if (now)
      await tx.query(
        "UPDATE ad_entities SET status = $2, effective_status = coalesce($3, effective_status), daily_budget = $4 WHERE id = $1",
        [row.entity_id, now.status, now.effectiveStatus, budgetFromApi(now.dailyBudget, row.currency)],
      );
    if (status === "done" && row.level === "campaign" && row.kind !== "resume") {
      const recommended =
        row.kind === "pause" ? "pausar" : row.new_budget! < row.before_budget! ? "reduzir_verba" : "aumentar_verba";
      await tx.query(
        "UPDATE ad_diagnoses SET status = 'done', acted_by = $2, acted_at = now() WHERE entity_id = $1 AND status = 'open' AND action = $3",
        [row.entity_id, auth.userId, recommended],
      );
    }
    await audit(tx, userActor(auth), {
      organizationId: row.organization_id,
      clientId: row.client_id,
      action: status === "done" ? "ads.change_done" : "ads.change_failed",
      entityType: "ad_action",
      entityId: row.id,
      metadata: { title: row.entity_name, kind: row.kind, before: row.before_budget, after: row.new_budget, error },
    });
  });
  if (status === "done") return { message: "Mudança aplicada e conferida na Meta." };
  if (status === "unknown")
    return {
      message: `Não deu para confirmar se a mudança entrou. Use "Conferir na Meta" antes de pedir de novo. ${error}`,
    };
  return { message: error! };
}

/** Quantas mudanças esperam uma decisão de quem está vendo. */
export async function pendingAdActions(auth: AuthContext): Promise<number> {
  if (!can(auth.role, "ads.approve")) return 0;
  return withTx(
    userCtx(auth.userId),
    async (tx) =>
      (
        await one<{ n: number }>(
          tx,
          `SELECT count(*)::int AS n FROM (
             SELECT client_id FROM ad_actions WHERE organization_id = $1 AND status IN ('pending', 'unknown')
             UNION ALL SELECT client_id FROM ad_launches WHERE organization_id = $1 AND status = 'pending') x
           JOIN clients c ON c.id = x.client_id AND c.status <> 'archived'`,
          [auth.organizationId],
        )
      ).n,
  );
}
