import { z } from "zod";
import { many, maybeOne, one, systemCtx, userCtx, withTx, type Queryable } from "../db";
import type { AuthContext } from "../auth/types";
import { assertCan } from "../authz/permissions";
import { AppError, ConflictError, IntegrationError, NotFoundError, RateLimitError } from "../errors";
import {
  AdsRateLimitError,
  type AdLevel,
  type EntityInfo,
  type AdsReader,
  type InsightRow,
} from "../integrations/ads-reader";
import { sleep } from "../integrations/social/http";
import { enqueueJob, type Job } from "../jobs/queue";
import { addDays, dateInTimeZone, daysBetween, hourInTimeZone, windowEnding, type DateWindow } from "@/lib/ads/dates";
import {
  budgetFromApi,
  countResults,
  isResultType,
  landingPageViews,
  purchaseValue,
  REMOVED_STATUS,
  resultTypeFor,
} from "@/lib/ads/results";
import { capitalize, PLATFORM_INFO, type AdPlatform } from "@/lib/ads/platforms";
import { connectionClient, markAdsReconnect } from "./ads-connections";
import { diagnoseAccount } from "./ads-diagnoses";

/**
 * Leitura das contas de anúncios. A primeira traz 90 dias; depois, uma por
 * dia, relendo os últimos 7 (as plataformas corrigem números recentes; no
 * Google são 30, porque a conversão conta no dia do clique). Tudo é gravado
 * por cima (upsert), então repetir nunca duplica.
 *
 * O worker roda por poucos minutos de cada vez: a leitura avança em passos
 * pequenos, grava em ad_accounts.sync_state onde parou e, quando o tempo da
 * fatia acaba ou a plataforma pede pausa, enfileira a continuação.
 */

export const ADS_SYNC_JOB = "ads.sync";

const FIRST_DAYS = 90;
const REREAD_DAYS: Record<AdPlatform, number> = { meta: 7, google: 30, tiktok: 7 };
const TERM_DAYS = 30;
const DEFAULT_SLICE_MS = 4 * 60_000;
/** Hora local da conta a partir da qual o dia anterior já está razoavelmente fechado. */
const DAILY_HOUR = 5;
const MANUAL_COOLDOWN_MIN = 15;
/** Sem progresso por este tempo, uma leitura "em andamento" é considerada abandonada. */
const STALE_MS = 3 * 3_600_000;
const LOCK_MIN = 10;
const MAX_WAIT_S = 3600;
const MAX_SLICES = 400;
const REPORT_CHUNK_DAYS = 30;
const MAX_REPORT_TRIES = 4;
const PAGE_SIZE = 200;
const MIN_PAGE_SIZE = 25;
const LEVELS: AdLevel[] = ["campaign", "adset", "ad"];

interface SyncState {
  runId: string;
  startedAt: string;
  touchedAt: string;
  /** Data de hoje no fuso da conta quando a leitura começou: define os períodos até o fim. */
  today: string;
  since: string;
  step: "entities" | "insights" | "reach" | "terms" | "finish";
  level: number;
  after: string | null;
  /** Primeiro dia do pedaço atual (insights). */
  chunkSince: string;
  chunkDays: number;
  reportId: string | null;
  reportTries: number;
  /** Itens por página na listagem; diminui se a Meta reclamar do tamanho. */
  pageSize: number;
  slices: number;
}

type AccountRow = {
  id: string;
  organization_id: string;
  client_id: string;
  connection_id: string | null;
  platform: AdPlatform;
  external_id: string;
  currency: string;
  timezone: string;
  is_demo: boolean;
  sync_status: string;
  sync_state: SyncState | null;
  backfilled_at: Date | null;
  last_synced_at: Date | null;
};

const ACCOUNT = `SELECT id, organization_id, client_id, connection_id, platform, external_id, currency, timezone, is_demo, sync_status, sync_state, backfilled_at, last_synced_at
  FROM ad_accounts WHERE id = $1`;

const inProgress = (state: SyncState | null, status: string, now: number) =>
  status === "syncing" && state !== null && now - Date.parse(state.touchedAt) < STALE_MS;

export async function enqueueFirstSync(
  tx: Queryable,
  o: { organizationId: string; clientId: string; accountId: string; userId: string },
): Promise<void> {
  await enqueueJob(tx, {
    organizationId: o.organizationId,
    clientId: o.clientId,
    type: ADS_SYNC_JOB,
    payload: { accountId: o.accountId },
    idempotencyKey: `${ADS_SYNC_JOB}:${o.accountId}:first`,
    createdBy: o.userId,
    maxAttempts: 5,
  });
}

/**
 * Enfileira a leitura do dia das contas que ainda não a tiveram. Pode ser
 * chamada quantas vezes for preciso: a chave por conta e por dia impede
 * repetição. Devolve quantas leituras entraram na fila.
 */
export async function enqueueDueAdsSyncs(now: Date): Promise<number> {
  return withTx(systemCtx("ads.enqueue_due"), async (tx) => {
    const accounts = await many<AccountRow & { created_at: Date }>(
      tx,
      `SELECT a.id, a.organization_id, a.client_id, a.connection_id, a.platform, a.external_id, a.currency, a.timezone, a.is_demo, a.sync_status, a.sync_state,
              a.backfilled_at, a.last_synced_at, a.created_at
       FROM ad_accounts a JOIN clients c ON c.id = a.client_id AND c.status <> 'archived'
       JOIN ad_connections n ON n.id = a.connection_id AND n.status = 'active'
       WHERE NOT a.is_demo ORDER BY a.last_synced_at NULLS FIRST, a.id`,
    );
    let queued = 0;
    for (const a of accounts) {
      if (inProgress(a.sync_state, a.sync_status, now.getTime())) continue;
      const today = dateInTimeZone(now, a.timezone);
      if (a.last_synced_at) {
        if (dateInTimeZone(a.last_synced_at, a.timezone) >= today || hourInTimeZone(now, a.timezone) < DAILY_HOUR)
          continue;
      } else if (now.getTime() - a.created_at.getTime() < 3_600_000) {
        // Recém-ligada: a primeira leitura já está na fila.
        continue;
      }
      const { created } = await enqueueJob(tx, {
        organizationId: a.organization_id,
        clientId: a.client_id,
        type: ADS_SYNC_JOB,
        payload: { accountId: a.id },
        idempotencyKey: `${ADS_SYNC_JOB}:${a.id}:${today}`,
        createdBy: null,
        maxAttempts: 5,
      });
      if (created) queued++;
    }
    return queued;
  });
}

/** "Atualizar agora": uma leitura extra, no máximo a cada 15 minutos por conta. */
export async function requestAdsSync(auth: AuthContext, accountId: string, now = new Date()): Promise<void> {
  assertCan(auth.role, "ads.manage");
  if (!z.string().uuid().safeParse(accountId).success) throw new NotFoundError("Conta de anúncios não encontrada.");
  await withTx(userCtx(auth.userId), async (tx) => {
    const a = await maybeOne<{
      client_id: string;
      connection_id: string | null;
      platform: AdPlatform;
      is_demo: boolean;
      sync_status: string;
      sync_state: SyncState | null;
      manual_sync_at: Date | null;
    }>(
      tx,
      `SELECT client_id, connection_id, platform, is_demo, sync_status, sync_state, manual_sync_at FROM ad_accounts
       WHERE id = $1 AND organization_id = $2 FOR UPDATE`,
      [accountId, auth.organizationId],
    );
    if (!a) throw new NotFoundError("Conta de anúncios não encontrada.");
    if (a.is_demo) throw new ConflictError("Estes são dados de demonstração: não há conta de anúncios para ler.");
    if (!a.connection_id)
      throw new ConflictError(
        `Esta conta está sem conexão com ${PLATFORM_INFO[a.platform].the}. Peça para a administração conectar em Integrações.`,
      );
    if (inProgress(a.sync_state, a.sync_status, now.getTime()))
      throw new ConflictError("A leitura já está em andamento. Os números aparecem assim que ela terminar.");
    const waited = a.manual_sync_at ? (now.getTime() - a.manual_sync_at.getTime()) / 60_000 : Infinity;
    if (waited < MANUAL_COOLDOWN_MIN) {
      const left = Math.max(1, Math.ceil(MANUAL_COOLDOWN_MIN - waited));
      throw new RateLimitError(
        `Atualização pedida há pouco. Tente de novo em ${left === 1 ? "1 minuto" : `${left} minutos`}.`,
      );
    }
    await tx.query(
      "UPDATE ad_accounts SET manual_sync_at = $2, sync_status = 'pending', last_error = NULL WHERE id = $1",
      [accountId, now.toISOString()],
    );
    await enqueueJob(tx, {
      organizationId: auth.organizationId,
      clientId: a.client_id,
      type: ADS_SYNC_JOB,
      payload: { accountId },
      idempotencyKey: `${ADS_SYNC_JOB}:${accountId}:manual:${now.getTime()}`,
      createdBy: auth.userId,
      maxAttempts: 5,
    });
  });
}

// ---------------------------------------------------------------------------
// Execução na fila
// ---------------------------------------------------------------------------

export interface SyncOptions {
  now?: () => Date;
  sliceMs?: number;
  /** Espera entre consultas de um relatório (os testes não esperam). */
  sleep?: (ms: number) => Promise<unknown>;
}

function newState(a: AccountRow, runId: string, now: Date): SyncState {
  const today = dateInTimeZone(now, a.timezone);
  const last = a.last_synced_at ? dateInTimeZone(a.last_synced_at, a.timezone) : null;
  const first = addDays(today, -FIRST_DAYS);
  // Depois de dias parada (conexão caída), relê desde a última leitura, sem passar dos 90 dias.
  const reread = addDays(last && last < today ? last : today, -REREAD_DAYS[a.platform]);
  const since = a.backfilled_at === null || reread < first ? first : reread;
  return {
    runId,
    startedAt: now.toISOString(),
    touchedAt: now.toISOString(),
    today,
    since,
    step: "entities",
    level: 0,
    after: null,
    chunkSince: since,
    chunkDays: REPORT_CHUNK_DAYS,
    reportId: null,
    reportTries: 0,
    pageSize: PAGE_SIZE,
    slices: 0,
  };
}

export async function handleAdsSync(job: Job, opts: SyncOptions = {}): Promise<Record<string, unknown>> {
  const now = opts.now ?? (() => new Date());
  const wait = opts.sleep ?? sleep;
  const accountId = String(job.payload.accountId ?? "");
  const runId = typeof job.payload.runId === "string" ? job.payload.runId : job.id;
  const continuation = typeof job.payload.runId === "string";
  const deadline = Date.now() + (opts.sliceMs ?? DEFAULT_SLICE_MS);

  // Reserva a conta: duas tarefas nunca leem a mesma conta ao mesmo tempo.
  const claimed = await withTx(systemCtx("ads.sync.claim"), async (tx) => {
    const lock = await tx.query(
      `UPDATE ad_accounts SET sync_lock_by = $2, sync_lock_until = now() + make_interval(mins => $3)
       WHERE id = $1 AND NOT is_demo AND (sync_lock_until IS NULL OR sync_lock_until < now() OR sync_lock_by = $2)`,
      [accountId, job.id, LOCK_MIN],
    );
    if (!lock.rowCount) return null;
    return one<AccountRow>(tx, ACCOUNT, [accountId]);
  });
  if (!claimed) return { skipped: "conta removida ou já em leitura" };
  const account = claimed;

  const release = () =>
    withTx(systemCtx("ads.sync.release"), (tx) =>
      tx.query(
        "UPDATE ad_accounts SET sync_lock_by = NULL, sync_lock_until = NULL WHERE id = $1 AND sync_lock_by = $2",
        [accountId, job.id],
      ),
    );

  try {
    let state = account.sync_state;
    const mine = state?.runId === runId;
    if (continuation && !mine) return { skipped: "leitura substituída por outra mais nova" };
    if (!mine && inProgress(state, account.sync_status, now().getTime())) return { skipped: "já em andamento" };
    if (!account.connection_id)
      throw new IntegrationError(
        `A conta está sem conexão com ${PLATFORM_INFO[account.platform].the}. Conecte de novo em Integrações.`,
        false,
        { providerCode: "token_invalid" },
      );
    if (!mine) state = newState(account, runId, now());
    const s = state!;
    const { client } = await connectionClient(account.organization_id, account.connection_id);

    const save = async (tx: Queryable) => {
      s.touchedAt = now().toISOString();
      const saved = await tx.query(
        `UPDATE ad_accounts SET sync_status = 'syncing', sync_state = $2, last_error = NULL, sync_lock_until = now() + make_interval(mins => $4)
         WHERE id = $1 AND sync_lock_by = $3`,
        [accountId, JSON.stringify(s), job.id, LOCK_MIN],
      );
      // Conta desligada ou reserva vencida e assumida por outra tarefa: esta para sem gravar nada.
      if (!saved.rowCount) throw new IntegrationError("A leitura foi interrompida: a conta mudou no meio.", false);
    };
    await withTx(systemCtx("ads.sync.start"), save);

    const pause = async (seconds: number, reason: string) => {
      s.slices++;
      if (s.slices > MAX_SLICES)
        throw new IntegrationError("A leitura passou do limite de etapas. Ela recomeça amanhã.", false);
      const delay = Math.min(MAX_WAIT_S, Math.max(0, seconds));
      await withTx(systemCtx("ads.sync.continue"), async (tx) => {
        await save(tx);
        await enqueueJob(tx, {
          organizationId: account.organization_id,
          clientId: account.client_id,
          type: ADS_SYNC_JOB,
          payload: { accountId, runId },
          idempotencyKey: `${ADS_SYNC_JOB}:${accountId}:${runId}:${s.slices}`,
          createdBy: job.created_by,
          maxAttempts: 5,
          runAfter: new Date(Date.now() + delay * 1000),
        });
        // Solta a conta junto com a continuação: outro worker pode pegá-la no mesmo instante.
        await tx.query("UPDATE ad_accounts SET sync_lock_by = NULL, sync_lock_until = NULL WHERE id = $1", [accountId]);
      });
      return { continues: true, reason, waitSeconds: delay, step: s.step, slice: s.slices };
    };

    while (s.step !== "finish") {
      if (Date.now() >= deadline) return await pause(0, "tempo da fatia");
      const rest = client.pauseSeconds();
      if (rest > 0) return await pause(rest, "uso da cota perto do limite");
      try {
        const next =
          s.step === "entities"
            ? await entitiesStep(client, account, s, save)
            : s.step === "insights"
              ? await insightsStep(client, account, s, save, { wait, deadline })
              : s.step === "reach"
                ? await reachStep(client, account, s, save)
                : await termsStep(client, account, s, save);
        if (next > 0) return await pause(next, "relatório em preparo");
      } catch (err) {
        if (err instanceof AdsRateLimitError) return await pause(err.retryAfterSeconds, "limite de uso da plataforma");
        throw err;
      }
    }

    await withTx(systemCtx("ads.sync.finish"), async (tx) => {
      await tx.query(
        `UPDATE ad_accounts SET sync_status = 'ok', sync_state = NULL, last_synced_at = $2, backfilled_at = coalesce(backfilled_at, $2), last_error = NULL
         WHERE id = $1`,
        [accountId, now().toISOString()],
      );
    });
    const campaigns = await diagnoseAccount(accountId, now());
    return { since: s.since, until: s.today, slices: s.slices, campaigns };
  } catch (err) {
    if (err instanceof IntegrationError && err.code === "token_invalid" && account.connection_id)
      await markAdsReconnect(account.organization_id, account.connection_id, err.message);
    throw err;
  } finally {
    await release();
  }
}

/** Falha definitiva: a conta mostra o motivo e a próxima leitura diária tenta de novo do começo. */
export async function markAdsSyncFailed(tx: Queryable, job: Job, message: string): Promise<void> {
  const accountId = String(job.payload.accountId ?? "");
  if (!z.string().uuid().safeParse(accountId).success) return;
  await tx.query(
    `UPDATE ad_accounts SET sync_status = 'error', sync_state = NULL, last_error = $2, sync_lock_by = NULL, sync_lock_until = NULL
     WHERE id = $1 AND (sync_state IS NULL OR sync_state->>'runId' = $3)`,
    [accountId, message.slice(0, 1000), String(job.payload.runId ?? job.id)],
  );
}

type Save = (tx: Queryable) => Promise<unknown>;

const tooMuchData = (err: unknown) => err instanceof AppError && err.code === "too_much_data";

const advance = (s: SyncState, step: SyncState["step"], level = 0) => {
  s.step = step;
  s.level = level;
  s.after = null;
  s.reportId = null;
  s.reportTries = 0;
  s.chunkSince = s.since;
};

// --- Campanhas, conjuntos e anúncios ----------------------------------------

async function entitiesStep(client: AdsReader, a: AccountRow, s: SyncState, save: Save): Promise<number> {
  const level = LEVELS[s.level]!;
  const page = await client.entities(a.external_id, level, s.after, s.pageSize).catch((err: unknown) => {
    if (tooMuchData(err) && s.pageSize > MIN_PAGE_SIZE) return null;
    throw err;
  });
  if (!page) {
    s.pageSize = Math.max(MIN_PAGE_SIZE, Math.floor(s.pageSize / 2));
    await withTx(systemCtx("ads.sync.entities"), save);
    return 0;
  }
  await withTx(systemCtx("ads.sync.entities"), async (tx) => {
    await upsertEntities(tx, a, level, page.rows, s.startedAt, client.budgetsInUnits ?? false);
    s.after = page.after;
    if (!page.after) {
      // Lista completa: o que não veio foi arquivado ou excluído na plataforma.
      await tx.query(
        `UPDATE ad_entities SET effective_status = $3 WHERE ad_account_id = $1 AND level = $2 AND last_seen_at < $4 AND effective_status IS DISTINCT FROM $3`,
        [a.id, level, REMOVED_STATUS, s.startedAt],
      );
      // No Google a campanha já diz o que busca.
      if (level === "adset" && a.platform !== "google") {
        // A campanha herda o resultado mais comum dos conjuntos (os ativos primeiro).
        await tx.query(
          `UPDATE ad_entities c SET result_type = x.result_type
           FROM (SELECT parent_id, coalesce(mode() WITHIN GROUP (ORDER BY result_type) FILTER (WHERE effective_status = 'ACTIVE'),
                                            mode() WITHIN GROUP (ORDER BY result_type)) AS result_type
                 FROM ad_entities WHERE ad_account_id = $1 AND level = 'adset' AND parent_id IS NOT NULL GROUP BY parent_id) x
           WHERE c.id = x.parent_id AND c.result_type <> x.result_type`,
          [a.id],
        );
      }
      if (s.level < LEVELS.length - 1) advance(s, "entities", s.level + 1);
      else {
        await recountResults(tx, a.id);
        advance(s, "insights");
      }
    }
    await save(tx);
  });
  return 0;
}

async function upsertEntities(
  tx: Queryable,
  a: AccountRow,
  level: AdLevel,
  rows: EntityInfo[],
  seenAt: string,
  inUnits: boolean,
) {
  if (rows.length === 0) return;
  const parentLevel = level === "adset" ? "campaign" : level === "ad" ? "adset" : null;
  const budget = (raw: string | null) => (inUnits ? Number(raw) || null : budgetFromApi(raw, a.currency));
  const unique = [...new Map(rows.map((r) => [r.id, r])).values()];
  const parents = parentLevel
    ? await parentMap(
        tx,
        a,
        parentLevel,
        unique.map((r) => r.parentId),
      )
    : new Map<string, Known>();
  await tx.query(
    `INSERT INTO ad_entities (organization_id, client_id, ad_account_id, level, external_id, parent_id, name, status, effective_status, objective,
       optimization_goal, result_type, daily_budget, lifetime_budget, learning_stage, learning_results, thumbnail_url, creative_title, creative_body,
       starts_at, ends_at, last_seen_at)
     SELECT $1, $2, $3, $4, r.external_id, r.parent_id, r.name, r.status, r.effective_status, r.objective, r.optimization_goal, r.result_type, r.daily_budget,
            r.lifetime_budget, r.learning_stage, r.learning_results, r.thumbnail_url, r.creative_title, r.creative_body, r.starts_at, r.ends_at, $6
     FROM jsonb_to_recordset($5::jsonb) AS r(external_id text, parent_id uuid, name text, status text, effective_status text, objective text,
       optimization_goal text, result_type text, daily_budget numeric, lifetime_budget numeric, learning_stage text, learning_results integer,
       thumbnail_url text, creative_title text, creative_body text, starts_at timestamptz, ends_at timestamptz)
     ON CONFLICT (ad_account_id, level, external_id) DO UPDATE SET
       parent_id = EXCLUDED.parent_id, name = EXCLUDED.name, status = EXCLUDED.status, effective_status = EXCLUDED.effective_status,
       objective = EXCLUDED.objective, optimization_goal = EXCLUDED.optimization_goal, result_type = EXCLUDED.result_type,
       daily_budget = EXCLUDED.daily_budget, lifetime_budget = EXCLUDED.lifetime_budget, learning_stage = EXCLUDED.learning_stage,
       learning_results = EXCLUDED.learning_results, thumbnail_url = EXCLUDED.thumbnail_url, creative_title = EXCLUDED.creative_title,
       creative_body = EXCLUDED.creative_body, starts_at = EXCLUDED.starts_at, ends_at = EXCLUDED.ends_at, last_seen_at = EXCLUDED.last_seen_at`,
    [
      a.organization_id,
      a.client_id,
      a.id,
      level,
      JSON.stringify(
        unique.map((r) => {
          const parent = r.parentId ? parents.get(r.parentId) : undefined;
          const learning = r.learningResults;
          return {
            external_id: r.id,
            parent_id: parent?.id ?? null,
            name: r.name.slice(0, 500),
            status: r.status?.slice(0, 60),
            effective_status: r.effectiveStatus?.slice(0, 60),
            objective: r.objective?.slice(0, 80),
            optimization_goal: r.optimizationGoal?.slice(0, 80),
            // O anúncio segue o conjunto; o conjunto, a própria otimização (com o objetivo da campanha como reserva).
            result_type:
              level === "ad" && parent
                ? parent.resultType
                : (r.resultType ??
                  resultTypeFor({
                    optimizationGoal: r.optimizationGoal,
                    customEvent: r.customEvent,
                    objective: r.objective ?? parent?.objective,
                  })),
            daily_budget: budget(r.dailyBudget),
            lifetime_budget: budget(r.lifetimeBudget),
            learning_stage: r.learningStage?.slice(0, 40),
            learning_results: learning === null ? null : Math.max(0, Math.round(Number(learning) || 0)),
            thumbnail_url: r.thumbnailUrl && r.thumbnailUrl.length <= 4000 ? r.thumbnailUrl : null,
            creative_title: r.creativeTitle?.slice(0, 1000),
            creative_body: r.creativeBody?.slice(0, 5000),
            starts_at: validDate(r.startsAt),
            ends_at: validDate(r.endsAt),
          };
        }),
      ),
      seenAt,
    ],
  );
}

const validDate = (v: string | null) => (v && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);

type Known = { id: string; resultType: string; objective: string | null };

async function known(tx: Queryable, a: AccountRow, level: AdLevel, ids: string[]): Promise<Map<string, Known>> {
  const rows = await many<{ id: string; external_id: string; result_type: string; objective: string | null }>(
    tx,
    "SELECT id, external_id, result_type, objective FROM ad_entities WHERE ad_account_id = $1 AND level = $2 AND external_id = ANY($3)",
    [a.id, level, [...new Set(ids)]],
  );
  return new Map(rows.map((r) => [r.external_id, { id: r.id, resultType: r.result_type, objective: r.objective }]));
}

/** Pais pelo código da plataforma; os que a listagem não trouxe (arquivados) ganham um registro mínimo. */
async function parentMap(tx: Queryable, a: AccountRow, level: AdLevel, ids: Array<string | null>) {
  const wanted = ids.filter((x): x is string => Boolean(x));
  const map = await known(tx, a, level, wanted);
  const missing = [...new Set(wanted)].filter((id) => !map.has(id));
  if (missing.length === 0) return map;
  await insertStubs(
    tx,
    a,
    level,
    missing.map((id) => ({ externalId: id, name: id, parentId: null, resultType: "link_click" })),
  );
  return known(tx, a, level, wanted);
}

async function insertStubs(
  tx: Queryable,
  a: AccountRow,
  level: AdLevel,
  rows: Array<{ externalId: string; name: string; parentId: string | null; resultType: string }>,
) {
  await tx.query(
    `INSERT INTO ad_entities (organization_id, client_id, ad_account_id, level, external_id, parent_id, name, effective_status, result_type, last_seen_at)
     SELECT $1, $2, $3, $4, r.external_id, r.parent_id, r.name, $6, r.result_type, 'epoch'
     FROM jsonb_to_recordset($5::jsonb) AS r(external_id text, parent_id uuid, name text, result_type text)
     ON CONFLICT (ad_account_id, level, external_id) DO NOTHING`,
    [
      a.organization_id,
      a.client_id,
      a.id,
      level,
      JSON.stringify(
        rows.map((r) => ({
          external_id: r.externalId,
          parent_id: r.parentId,
          name: r.name.slice(0, 500),
          result_type: r.resultType,
        })),
      ),
      REMOVED_STATUS,
    ],
  );
}

/** Se o resultado buscado mudou, os dias já lidos são recontados pelas ações guardadas. */
async function recountResults(tx: Queryable, accountId: string) {
  const rows = await many<{
    entity_id: string;
    date: string;
    result_type: string;
    actions: { actions?: Record<string, number> };
    impressions: number;
    link_clicks: number;
    thruplays: number;
  }>(
    tx,
    `SELECT m.entity_id, m.date::text AS date, e.result_type, m.actions, m.impressions, m.link_clicks, m.thruplays
     FROM ad_metrics_daily m JOIN ad_entities e ON e.id = m.entity_id WHERE e.ad_account_id = $1 AND m.result_type <> e.result_type`,
    [accountId],
  );
  if (rows.length === 0) return;
  await tx.query(
    `UPDATE ad_metrics_daily m SET results = r.results, result_type = r.result_type
     FROM jsonb_to_recordset($1::jsonb) AS r(entity_id uuid, date date, results numeric, result_type text)
     WHERE m.entity_id = r.entity_id AND m.date = r.date`,
    [
      JSON.stringify(
        rows.map((r) => ({
          entity_id: r.entity_id,
          date: r.date,
          result_type: r.result_type,
          results: countResults(isResultType(r.result_type) ? r.result_type : "link_click", {
            actions: r.actions.actions ?? {},
            impressions: r.impressions,
            linkClicks: r.link_clicks,
            thruplays: r.thruplays,
          }),
        })),
      ),
    ],
  );
}

// --- Números por dia ----------------------------------------------------------

/** Devolve quantos segundos esperar antes de continuar (0 = seguir). */
async function insightsStep(
  client: AdsReader,
  a: AccountRow,
  s: SyncState,
  save: Save,
  o: { wait: (ms: number) => Promise<unknown>; deadline: number },
): Promise<number> {
  const level = LEVELS[s.level]!;
  if (s.chunkSince > s.today) {
    await withTx(systemCtx("ads.sync.insights"), async (tx) => {
      if (s.level < LEVELS.length - 1) advance(s, "insights", s.level + 1);
      else advance(s, client.reachByRange ? "reach" : client.searchTerms ? "terms" : "finish");
      await save(tx);
    });
    return 0;
  }
  const left = daysBetween(s.chunkSince, s.today) + 1;
  const days = Math.min(s.chunkDays, left);
  const range = { since: s.chunkSince, until: addDays(s.chunkSince, days - 1) };
  // O tamanho do que FALTA decide o caminho: um pedaço curto no fim de 90 dias também vai direto.
  const { reports, directDays } = client;
  const direct = !reports || days <= directDays || left <= directDays + 1;
  try {
    if (!direct && !s.reportId) {
      s.reportId = await reports.start(a.external_id, level, range);
      s.after = null;
      await withTx(systemCtx("ads.sync.report"), save);
    }
    if (reports && s.reportId) {
      for (let i = 0; ; i++) {
        const status = await reports.status(s.reportId);
        if (status === "done") break;
        if (status === "failed") {
          s.reportId = null;
          s.reportTries++;
          if (s.reportTries >= MAX_REPORT_TRIES)
            throw new IntegrationError(
              `${capitalize(PLATFORM_INFO[a.platform].the)} não conseguiu montar o relatório dos números. Nova tentativa depois.`,
              true,
              { providerCode: "report_failed" },
            );
          s.chunkDays = Math.max(directDays, Math.floor(days / 2));
          await withTx(systemCtx("ads.sync.report"), save);
          return 0;
        }
        // Relatório demorado: devolve o worker para outras tarefas e volta em um minuto.
        if (i >= 10 || Date.now() + 5_000 >= o.deadline) return 60;
        await o.wait(4_000);
      }
    }
    const page =
      reports && s.reportId
        ? await reports.rows(s.reportId, level, s.after)
        : await client.dailyInsights(a.external_id, level, range, s.after);
    await withTx(systemCtx("ads.sync.insights"), async (tx) => {
      await upsertMetrics(tx, a, level, page.rows);
      s.after = page.after;
      if (!page.after) {
        s.chunkSince = addDays(range.until, 1);
        s.reportId = null;
        s.reportTries = 0;
      }
      await save(tx);
    });
    return 0;
  } catch (err) {
    if (!tooMuchData(err)) throw err;
    if (days <= 1)
      throw new IntegrationError(
        `A conta tem dados demais num só dia para a API ${PLATFORM_INFO[a.platform].of} devolver.`,
        false,
        { providerCode: "too_much_data" },
      );
    // Pedaço menor, do mesmo ponto: o que já entrou é regravado igual.
    s.chunkDays = Math.max(1, Math.floor(days / 2));
    s.after = null;
    s.reportId = null;
    await withTx(systemCtx("ads.sync.insights"), save);
    return 0;
  }
}

/** Códigos da plataforma → registros nossos; campanhas arquivadas, que só aparecem nos números, ganham registro mínimo. */
async function entitiesFor(tx: Queryable, a: AccountRow, level: AdLevel, rows: InsightRow[]) {
  const ids = rows.map((r) => r.entityId);
  const map = await known(tx, a, level, ids);
  const missing = [...new Map(rows.filter((r) => !map.has(r.entityId)).map((r) => [r.entityId, r])).values()];
  if (missing.length === 0) return map;
  const parentLevel = level === "adset" ? "campaign" : level === "ad" ? "adset" : null;
  const parents = parentLevel
    ? await parentMap(
        tx,
        a,
        parentLevel,
        missing.map((r) => r.parentId),
      )
    : new Map<string, Known>();
  await insertStubs(
    tx,
    a,
    level,
    missing.map((r) => {
      const parent = r.parentId ? parents.get(r.parentId) : undefined;
      return {
        externalId: r.entityId,
        name: r.name,
        parentId: parent?.id ?? null,
        resultType: parent?.resultType ?? resultTypeFor({ objective: r.objective }),
      };
    }),
  );
  return known(tx, a, level, ids);
}

async function upsertMetrics(tx: Queryable, a: AccountRow, level: AdLevel, rows: InsightRow[]) {
  if (rows.length === 0) return;
  const entities = await entitiesFor(tx, a, level, rows);
  const unique = [...new Map(rows.map((r) => [`${r.entityId}|${r.since}`, r])).values()];
  const values = unique.map((r) => {
    const e = entities.get(r.entityId)!;
    const type = isResultType(e.resultType) ? e.resultType : "link_click";
    return {
      entity_id: e.id,
      date: r.since,
      spend: r.spend,
      impressions: r.impressions,
      reach: r.reach,
      frequency: r.frequency,
      clicks: r.clicks,
      link_clicks: r.linkClicks,
      landing_page_views: Math.max(0, Math.round(landingPageViews(r.actions))),
      results: Math.max(0, countResults(type, r)),
      result_type: type,
      conversion_value: purchaseValue(r.values),
      video_3s: r.video3s,
      thruplays: r.thruplays,
      search_share: r.search?.share ?? null,
      search_lost_budget: r.search?.lostBudget ?? null,
      search_lost_rank: r.search?.lostRank ?? null,
      actions: { actions: r.actions, values: r.values },
    };
  });
  await tx.query(
    `INSERT INTO ad_metrics_daily (entity_id, date, organization_id, client_id, spend, impressions, reach, frequency, clicks, link_clicks, landing_page_views,
       results, result_type, conversion_value, video_3s, thruplays, search_share, search_lost_budget, search_lost_rank, actions)
     SELECT r.entity_id, r.date, $1, $2, r.spend, r.impressions, r.reach, r.frequency, r.clicks, r.link_clicks, r.landing_page_views, r.results, r.result_type,
            r.conversion_value, r.video_3s, r.thruplays, r.search_share, r.search_lost_budget, r.search_lost_rank, r.actions
     FROM jsonb_to_recordset($3::jsonb) AS r(entity_id uuid, date date, spend numeric, impressions bigint, reach bigint, frequency numeric, clicks bigint,
       link_clicks bigint, landing_page_views bigint, results numeric, result_type text, conversion_value numeric, video_3s bigint, thruplays bigint,
       search_share numeric, search_lost_budget numeric, search_lost_rank numeric, actions jsonb)
     ON CONFLICT (entity_id, date) DO UPDATE SET
       spend = EXCLUDED.spend, impressions = EXCLUDED.impressions, reach = EXCLUDED.reach, frequency = EXCLUDED.frequency, clicks = EXCLUDED.clicks,
       link_clicks = EXCLUDED.link_clicks, landing_page_views = EXCLUDED.landing_page_views, results = EXCLUDED.results, result_type = EXCLUDED.result_type,
       conversion_value = EXCLUDED.conversion_value, video_3s = EXCLUDED.video_3s, thruplays = EXCLUDED.thruplays, search_share = EXCLUDED.search_share,
       search_lost_budget = EXCLUDED.search_lost_budget, search_lost_rank = EXCLUDED.search_lost_rank, actions = EXCLUDED.actions,
       updated_at = now()`,
    [a.organization_id, a.client_id, JSON.stringify(values)],
  );
}

// --- Alcance por período --------------------------------------------------------

/** Períodos que terminam ontem: 7, 14 e 28 dias e o mês até ontem; mais os 7 dias anteriores (cansaço do criativo). */
export function reachWindows(today: string): Array<{ date: string; key: string; range: DateWindow }> {
  const until = addDays(today, -1);
  const dayOfMonth = Number(until.slice(8, 10));
  return [
    { date: until, key: "7", range: windowEnding(until, 7) },
    { date: until, key: "14", range: windowEnding(until, 14) },
    { date: until, key: "28", range: windowEnding(until, 28) },
    { date: until, key: "mes", range: windowEnding(until, dayOfMonth) },
    { date: addDays(until, -7), key: "7", range: windowEnding(addDays(until, -7), 7) },
  ];
}

async function reachStep(client: AdsReader, a: AccountRow, s: SyncState, save: Save): Promise<number> {
  const level = LEVELS[s.level]!;
  const windows = reachWindows(s.today);
  const id = (r: { since: string; until: string }) => `${r.since}|${r.until}`;
  const ranges = [
    ...new Map(windows.map((w) => [id(w.range), { since: w.range.since, until: w.range.until }])).values(),
  ];
  // O alcance é complementar: conta grande demais fica sem ele neste nível, e o resto da leitura segue.
  const page = await client.reachByRange!(a.external_id, level, ranges, s.after).catch((err: unknown) => {
    if (tooMuchData(err)) return { rows: [], after: null };
    throw err;
  });
  await withTx(systemCtx("ads.sync.reach"), async (tx) => {
    const rows = page.rows.filter((r) => r.reach > 0);
    if (rows.length > 0) {
      const entities = await entitiesFor(tx, a, level, rows);
      const merged = new Map<
        string,
        { entity_id: string; date: string; result_type: string; reach: Record<string, number> }
      >();
      for (const r of rows) {
        const e = entities.get(r.entityId)!;
        for (const w of windows) {
          if (id(w.range) !== id(r)) continue;
          const key = `${e.id}|${w.date}`;
          const row = merged.get(key) ?? { entity_id: e.id, date: w.date, result_type: e.resultType, reach: {} };
          row.reach[w.key] = r.reach;
          merged.set(key, row);
        }
      }
      if (merged.size > 0)
        await tx.query(
          `INSERT INTO ad_metrics_daily AS m (entity_id, date, organization_id, client_id, result_type, reach_windows)
           SELECT r.entity_id, r.date, $1, $2, r.result_type, r.reach FROM jsonb_to_recordset($3::jsonb) AS r(entity_id uuid, date date, result_type text, reach jsonb)
           ON CONFLICT (entity_id, date) DO UPDATE SET reach_windows = m.reach_windows || EXCLUDED.reach_windows, updated_at = now()`,
          [a.organization_id, a.client_id, JSON.stringify([...merged.values()])],
        );
    }
    s.after = page.after;
    if (!page.after) {
      if (s.level < LEVELS.length - 1) advance(s, "reach", s.level + 1);
      else advance(s, client.searchTerms ? "terms" : "finish");
    }
    await save(tx);
  });
  return 0;
}

// --- Termos de busca (Google) -----------------------------------------------------

/** Troca a lista inteira: os termos somados nos últimos 30 dias, até ontem. */
async function termsStep(client: AdsReader, a: AccountRow, s: SyncState, save: Save): Promise<number> {
  const until = addDays(s.today, -1);
  const range = { since: addDays(until, -(TERM_DAYS - 1)), until };
  const rows = (await client.searchTerms?.(a.external_id, range)) ?? [];
  await withTx(systemCtx("ads.sync.terms"), async (tx) => {
    const campaigns = await known(
      tx,
      a,
      "campaign",
      rows.map((r) => r.campaignId),
    );
    await tx.query(
      "DELETE FROM ad_search_terms t USING ad_entities e WHERE e.id = t.entity_id AND e.ad_account_id = $1",
      [a.id],
    );
    await tx.query(
      `INSERT INTO ad_search_terms (entity_id, term, organization_id, client_id, status, since, until, spend, impressions, clicks, conversions, conversion_value)
       SELECT r.entity_id, r.term, $1, $2, r.status, $3, $4, r.spend, r.impressions, r.clicks, r.conversions, r.conversion_value
       FROM jsonb_to_recordset($5::jsonb) AS r(entity_id uuid, term text, status text, spend numeric, impressions bigint, clicks bigint, conversions numeric, conversion_value numeric)
       ON CONFLICT (entity_id, term) DO NOTHING`,
      [
        a.organization_id,
        a.client_id,
        range.since,
        range.until,
        JSON.stringify(
          rows.flatMap((r) => {
            const e = campaigns.get(r.campaignId);
            return e
              ? [
                  {
                    entity_id: e.id,
                    term: r.term.slice(0, 500),
                    status: r.status.slice(0, 40),
                    spend: Math.max(0, r.spend),
                    impressions: r.impressions,
                    clicks: r.clicks,
                    conversions: Math.max(0, r.conversions),
                    conversion_value: r.conversionValue,
                  },
                ]
              : [];
          }),
        ),
      ],
    );
    advance(s, "finish");
    await save(tx);
  });
  return 0;
}
