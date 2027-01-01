import crypto from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { many, one, systemCtx, userCtx, withTx } from "../../src/server/db";
import { ConflictError, ForbiddenError, NotFoundError, RateLimitError, ValidationError } from "../../src/server/errors";
import type { AuthContext } from "../../src/server/auth/types";
import { setProviderOverride } from "../../src/server/ai/gateway";
import { setSocialFetch } from "../../src/server/integrations/social/http";
import { processNextJob } from "../../src/server/jobs/worker";
import type { Job } from "../../src/server/jobs/queue";
import {
  getAdGoals,
  getAdPacing,
  linkAdAccount,
  listAdAccounts,
  saveAdGoals,
  unlinkAdAccount,
} from "../../src/server/services/ads-accounts";
import { getCampaign, listCampaigns, monthlyAdTotals } from "../../src/server/services/ads-campaigns";
import {
  adsConnectionState,
  connectSystemUser,
  disconnectAds,
  finishAdsLogin,
  listAdsConnections,
  listAvailableAccounts,
  startAdsLogin,
} from "../../src/server/services/ads-connections";
import {
  diagnoseAccount,
  explainDiagnosis,
  getDiagnosisBriefing,
  listDiagnoses,
  listOpenDiagnoses,
  setDiagnosisStatus,
} from "../../src/server/services/ads-diagnoses";
import { enqueueDueAdsSyncs, handleAdsSync, requestAdsSync } from "../../src/server/services/ads-sync";
import { createClient } from "../../src/server/services/clients";
import { currentMonth, shiftMonth } from "../../src/server/services/editorial";
import {
  getClientResults,
  MONTHLY_FIELDS,
  saveMonthlyNumbers,
  type MonthlyNumbers,
} from "../../src/server/services/results";
import { saveAppCredentials } from "../../src/server/services/integration-apps";
import { updateMember } from "../../src/server/services/users";
import { addDays, dateInTimeZone } from "../../src/lib/ads/dates";
import { addMember, FakeProvider, newOrg } from "./helpers";
import { fakeFetch } from "../support/fake-fetch";
import { metaAdsLoginRoutes, metaAdsRoutes, type FakeAdAccount } from "../support/fake-meta-ads";

afterEach(() => setSocialFetch(undefined));

const TOKEN = "EAAtokendosistema012345678901234567890123456789";
const ZONE = "America/Sao_Paulo";
const today = () => dateInTimeZone(new Date(), ZONE);
const DAY = 86_400_000;
let seq = 1000;
const accountNumber = () => String(++seq);

const sys = <T extends object>(sql: string, args: unknown[] = []) =>
  withTx(systemCtx("teste"), (tx) => many<T>(tx, sql, args));

async function drain() {
  while (await processNextJob("teste-campanhas")) {
    // processa a fila
  }
}

async function connect(owner: AuthContext, accounts: Array<{ id: string; name: string; currency?: string }>) {
  await saveAppCredentials(owner, "meta", { publicId: "1234567890", secret: "segredo-do-app-meta" });
  setSocialFetch(fakeFetch(metaAdsLoginRoutes(accounts)).fn);
  return connectSystemUser(owner, TOKEN);
}

/** Agência com a Meta conectada e uma conta ligada ao cliente (sem ler ainda). */
async function linked(campaigns?: FakeAdAccount["campaigns"]) {
  const { owner } = await newOrg();
  const client = await createClient(owner, { name: "Clínica Teste" });
  const account: FakeAdAccount = {
    id: accountNumber(),
    campaigns: campaigns ?? [
      { id: "501", name: "Leads boa", spend: 100, leads: 10 },
      { id: "502", name: "Leads ruim", spend: 100, leads: 2 },
    ],
  };
  await connect(owner, [{ id: account.id, name: "Conta da clínica" }]);
  const { accountId } = await linkAdAccount(owner, client.id, account.id);
  return { owner, clientId: client.id, account, accountId };
}

async function synced(campaigns?: FakeAdAccount["campaigns"]) {
  const s = await linked(campaigns);
  setSocialFetch(fakeFetch(metaAdsRoutes(s.account)).fn);
  await drain();
  return s;
}

describe("conexão de anúncios", () => {
  it("token de usuário do sistema: guarda criptografado, lista as contas e exige administração", async () => {
    const { owner } = await newOrg();
    await expect(connectSystemUser(owner, TOKEN)).rejects.toThrow(/app da Meta/);
    const off = { appReady: false, connected: false, needsReconnect: false };
    expect(await adsConnectionState(owner)).toEqual({
      connected: false,
      needsReconnect: false,
      platforms: { meta: off, google: off, tiktok: off },
    });
    const r = await connect(owner, [{ id: "71", name: "Conta A" }]);
    expect(r.message).toContain("1 conta de anúncios encontrada");
    const [row] = await sys<{ token_sealed: string; token_hint: string }>(
      "SELECT token_sealed, token_hint FROM ad_connections WHERE organization_id = $1",
      [owner.organizationId],
    );
    expect(row!.token_sealed).not.toContain(TOKEN);
    expect(row!.token_hint).toBe("••••6789");
    expect(await adsConnectionState(owner)).toEqual({
      connected: true,
      needsReconnect: false,
      platforms: { meta: { appReady: true, connected: true, needsReconnect: false }, google: off, tiktok: off },
    });
    // O registro de auditoria não leva o token.
    const logs = await sys<{ metadata: unknown }>(
      "SELECT metadata FROM audit_logs WHERE organization_id = $1 AND action = 'ads.connected'",
      [owner.organizationId],
    );
    expect(logs).toHaveLength(1);
    expect(JSON.stringify(logs)).not.toContain(TOKEN);

    const editor = await addMember(owner, "editor");
    await expect(connectSystemUser(editor, TOKEN)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(listAdsConnections(editor)).rejects.toBeInstanceOf(ForbiddenError);
    // Nem uma consulta direta mostra a conexão para quem não administra.
    expect(await withTx(userCtx(editor.userId), (tx) => many(tx, "SELECT id FROM ad_connections"))).toEqual([]);
    // Quem liga contas vê só a lista das que estão livres.
    expect((await listAvailableAccounts(editor)).map((a) => a.name)).toEqual(["Conta A"]);

    const [c] = await listAdsConnections(owner);
    await disconnectAds(owner, c!.id);
    expect(await listAdsConnections(owner)).toEqual([]);
  });

  it("recusa token de outro app, sem ads_read ou incompleto", async () => {
    const { owner } = await newOrg();
    await saveAppCredentials(owner, "meta", { publicId: "1234567890", secret: "segredo-do-app-meta" });
    await expect(connectSystemUser(owner, "curto")).rejects.toBeInstanceOf(ValidationError);
    setSocialFetch(fakeFetch(metaAdsLoginRoutes([], { appId: "999" })).fn);
    await expect(connectSystemUser(owner, TOKEN)).rejects.toThrow(/outro app/);
    setSocialFetch(fakeFetch(metaAdsLoginRoutes([], { scopes: ["pages_show_list"] })).fn);
    await expect(connectSystemUser(owner, TOKEN)).rejects.toThrow(/ads_read/);
  });

  it("login do Facebook: pedido de uso único, da mesma pessoa, e cancelamento", async () => {
    const { owner } = await newOrg();
    await saveAppCredentials(owner, "meta", { publicId: "1234567890", secret: "segredo-do-app-meta" });
    const state = new URL(await startAdsLogin(owner)).searchParams.get("state")!;
    expect(state).toMatch(/^ads\./);
    const other = await newOrg();
    await expect(finishAdsLogin(other.owner, { code: "x", state })).rejects.toBeInstanceOf(ValidationError);
    setSocialFetch(fakeFetch(metaAdsLoginRoutes([{ id: "72", name: "Conta B" }])).fn);
    expect((await finishAdsLogin(owner, { code: "codigo", state })).message).toContain("Agência Sistema");
    await expect(finishAdsLogin(owner, { code: "codigo", state })).rejects.toBeInstanceOf(ConflictError);
    const again = new URL(await startAdsLogin(owner)).searchParams.get("state")!;
    await expect(finishAdsLogin(owner, { state: again, error: "access_denied" })).rejects.toThrow(/cancelada/);
  });
});

describe("leitura na fila", () => {
  it("primeira leitura traz 90 dias nos três níveis, com alcance por período e veredito", async () => {
    const { owner, clientId, accountId } = await synced();
    const [a] = await listAdAccounts(owner, clientId);
    expect(a).toMatchObject({ syncStatus: "ok", lastError: null, connected: true });
    const levels = await sys<{ level: string; n: number; days: number; first: string }>(
      `SELECT e.level, count(DISTINCT e.id)::int AS n, count(*)::int AS days, min(m.date)::text AS first
       FROM ad_entities e JOIN ad_metrics_daily m ON m.entity_id = e.id WHERE e.ad_account_id = $1 GROUP BY e.level ORDER BY e.level`,
      [accountId],
    );
    expect(levels.map((l) => [l.level, l.n])).toEqual([
      ["ad", 2],
      ["adset", 2],
      ["campaign", 2],
    ]);
    // Alcance dos 7 dias anteriores cai em linhas que já existem: 90 dias + hoje, por item.
    expect(levels.every((l) => l.first === addDays(today(), -90) && l.days === 2 * 91)).toBe(true);

    const rows = await listCampaigns(owner, { clientId });
    expect(rows.map((r) => [r.name, r.totals.spend, r.totals.results, r.reach])).toEqual([
      ["Leads ruim", 700, 14, 7000],
      ["Leads boa", 700, 70, 7000],
    ]);
    expect(rows[0]).toMatchObject({ resultType: "lead", currency: "BRL", dailyBudget: 50, trendPct: 0 });
    // Impressões do período divididas pelas pessoas únicas do período.
    expect(rows[0]!.frequency).toBe(5);
    expect((await listCampaigns(owner, { clientId, period: "28" }))[0]!.reach).toBe(28_000);
  });

  it("repetir a leitura não duplica, corrige os dias relidos e marca o que saiu da conta", async () => {
    const { owner, clientId, account, accountId } = await synced();
    const count = () =>
      sys<{ entities: number; days: number; diagnoses: number }>(
        `SELECT (SELECT count(*)::int FROM ad_entities WHERE ad_account_id = $1) AS entities,
                (SELECT count(*)::int FROM ad_metrics_daily m JOIN ad_entities e ON e.id = m.entity_id WHERE e.ad_account_id = $1) AS days,
                (SELECT count(*)::int FROM ad_diagnoses d JOIN ad_entities e ON e.id = d.entity_id WHERE e.ad_account_id = $1) AS diagnoses`,
        [accountId],
      );
    const before = await count();
    account.campaigns[0]!.spend = 150;
    account.campaigns[1]!.archived = true;
    const fake = fakeFetch(metaAdsRoutes(account));
    setSocialFetch(fake.fn);
    await requestAdsSync(owner, accountId);
    await drain();
    expect(await count()).toEqual(before);
    // Só os últimos dias foram relidos: nenhum relatório longo.
    expect(fake.calls.some((c) => c.method === "POST")).toBe(false);
    const rows = await listCampaigns(owner, { clientId, period: "28" });
    const good = rows.find((r) => r.name === "Leads boa")!;
    // 7 dias relidos a 150 e 21 antigos a 100.
    expect(good.totals.spend).toBe(7 * 150 + 21 * 100);
    expect(rows.find((r) => r.name === "Leads ruim")!.effectiveStatus).toBe("REMOVED");
    // Pedir de novo em seguida respeita a espera.
    await expect(requestAdsSync(owner, accountId)).rejects.toBeInstanceOf(RateLimitError);
    await expect(requestAdsSync(owner, accountId, new Date(Date.now() + 16 * 60_000))).resolves.toBeUndefined();
  });

  it("campanha arquivada que só aparece nos números ganha registro e conta no mês", async () => {
    const { accountId } = await synced([
      { id: "601", name: "Antiga", spend: 10, leads: 1, archived: true },
      { id: "602", name: "Atual", spend: 20, leads: 2 },
    ]);
    const rows = await sys<{ level: string; effective_status: string; parent: boolean; result_type: string }>(
      `SELECT level, effective_status, parent_id IS NOT NULL AS parent, result_type FROM ad_entities
       WHERE ad_account_id = $1 AND external_id LIKE '601%' ORDER BY length(external_id), external_id`,
      [accountId],
    );
    expect(rows).toEqual([
      { level: "campaign", effective_status: "REMOVED", parent: false, result_type: "lead" },
      { level: "adset", effective_status: "REMOVED", parent: true, result_type: "lead" },
      { level: "ad", effective_status: "REMOVED", parent: true, result_type: "lead" },
    ]);
  });

  it("para na metade e continua de onde estava, em fatias, até terminar", async () => {
    const { owner, clientId, account, accountId } = await linked();
    const fake = fakeFetch(metaAdsRoutes(account, { pageSize: 25 }));
    setSocialFetch(fake.fn);
    let slices = 0;
    for (; slices < 200; slices++) {
      const [job] = await sys<Job>(
        "UPDATE jobs SET status = 'running' WHERE id = (SELECT id FROM jobs WHERE type = 'ads.sync' AND status = 'queued' AND client_id = $1 LIMIT 1) RETURNING *",
        [clientId],
      );
      if (!job) break;
      // Relógio que estoura a fatia logo depois do primeiro passo.
      let calls = 0;
      const real = Date.now;
      Date.now = () => real() + (calls++ > 2 ? 60_000 : 0);
      try {
        await handleAdsSync(job, { sliceMs: 30_000, sleep: async () => undefined });
      } finally {
        Date.now = real;
      }
      await sys("UPDATE jobs SET status = 'succeeded' WHERE id = $1", [job.id]);
    }
    expect(slices).toBeGreaterThan(5);
    const [a] = await listAdAccounts(owner, clientId);
    expect(a!.syncStatus).toBe("ok");
    const [n] = await sys<{ n: number; spend: number }>(
      "SELECT count(*)::int AS n, sum(m.spend)::float8 AS spend FROM ad_metrics_daily m JOIN ad_entities e ON e.id = m.entity_id WHERE e.ad_account_id = $1 AND e.level = 'campaign'",
      [accountId],
    );
    expect(n).toEqual({ n: 2 * 91, spend: 2 * 91 * 100 });
  });

  it("limite de uso da Meta: espera o tempo pedido e continua, sem gastar tentativa", async () => {
    const { owner, clientId, account } = await linked();
    let blocked = true;
    const routes = metaAdsRoutes(account, {
      intercept: (url) =>
        blocked && url.pathname.endsWith("/adsets")
          ? {
              status: 400,
              json: { error: { code: 80004, message: "too many calls" } },
              headers: {
                "x-business-use-case-usage": JSON.stringify({ "1": [{ estimated_time_to_regain_access: 12 }] }),
              },
            }
          : null,
    });
    setSocialFetch(fakeFetch(routes).fn);
    await drain();
    const [job] = await sys<{ status: string; attempts: number; wait: number }>(
      "SELECT status, attempts, extract(epoch FROM run_after - now())::int AS wait FROM jobs WHERE client_id = $1 AND type = 'ads.sync' ORDER BY created_at DESC LIMIT 1",
      [clientId],
    );
    expect(job).toMatchObject({ status: "queued", attempts: 0 });
    expect(job!.wait).toBeGreaterThan(700);
    expect((await listAdAccounts(owner, clientId))[0]).toMatchObject({ syncStatus: "syncing", lastError: null });
    blocked = false;
    await sys("UPDATE jobs SET run_after = now() WHERE client_id = $1 AND status = 'queued'", [clientId]);
    await drain();
    expect((await listAdAccounts(owner, clientId))[0]!.syncStatus).toBe("ok");
  });

  it("dados demais: divide o período e chega ao mesmo resultado", async () => {
    const { account, accountId } = await linked();
    const tooBig = (range: string) => {
      const { since, until } = JSON.parse(range) as { since: string; until: string };
      return Date.parse(until) - Date.parse(since) > 9 * DAY;
    };
    const fake = fakeFetch(
      metaAdsRoutes(account, {
        intercept: (url, init) =>
          init.method === "POST" && tooBig(new URLSearchParams(init.body as URLSearchParams).get("time_range")!)
            ? { status: 400, json: { error: { code: 100, error_subcode: 1487534, message: "too much" } } }
            : null,
      }),
    );
    setSocialFetch(fake.fn);
    await drain();
    const [n] = await sys<{ n: number }>(
      "SELECT count(*)::int AS n FROM ad_metrics_daily m JOIN ad_entities e ON e.id = m.entity_id WHERE e.ad_account_id = $1 AND e.level = 'campaign'",
      [accountId],
    );
    expect(n!.n).toBe(2 * 91);
  });

  it("token inválido: conexão pede para reconectar, a conta mostra o motivo e reconectar resolve", async () => {
    const { owner, clientId, account, accountId } = await linked();
    setSocialFetch(
      fakeFetch(
        metaAdsRoutes(account, { intercept: () => ({ status: 401, json: { error: { code: 190, message: "x" } } }) }),
      ).fn,
    );
    await drain();
    expect(await adsConnectionState(owner)).toMatchObject({ connected: false, needsReconnect: true });
    expect((await listAdAccounts(owner, clientId))[0]).toMatchObject({ syncStatus: "error", connected: false });
    // Sem conexão, a leitura diária nem entra na fila.
    await sys("UPDATE ad_accounts SET created_at = now() - interval '2 days' WHERE id = $1", [accountId]);
    await enqueueDueAdsSyncs(new Date());
    const queued = () =>
      sys("SELECT id FROM jobs WHERE client_id = $1 AND type = 'ads.sync' AND status = 'queued'", [clientId]);
    expect(await queued()).toHaveLength(0);
    await connect(owner, [{ id: account.id, name: "Conta da clínica" }]);
    await enqueueDueAdsSyncs(new Date());
    expect(await queued()).toHaveLength(1);
    setSocialFetch(fakeFetch(metaAdsRoutes(account)).fn);
    await drain();
    expect((await listAdAccounts(owner, clientId))[0]).toMatchObject({ syncStatus: "ok", connected: true });
  });

  it("leitura diária: uma por conta e por dia, a partir da manhã da conta", async () => {
    const { accountId, clientId } = await synced();
    const jobs = async () =>
      (await sys("SELECT id FROM jobs WHERE client_id = $1 AND type = 'ads.sync' AND status = 'queued'", [clientId]))
        .length;
    // Amanhã, 3h em São Paulo (6h UTC): cedo demais. Às 6h: entra, e só uma vez.
    const tomorrow = addDays(today(), 1);
    await enqueueDueAdsSyncs(new Date(`${tomorrow}T06:00:00Z`));
    expect(await jobs()).toBe(0);
    await enqueueDueAdsSyncs(new Date(`${tomorrow}T09:00:00Z`));
    await enqueueDueAdsSyncs(new Date(`${tomorrow}T10:00:00Z`));
    expect(await jobs()).toBe(1);
    await sys("DELETE FROM jobs WHERE payload->>'accountId' = $1", [accountId]);
  });

  it("desligar a conta apaga os números e cancela a leitura na fila", async () => {
    const { owner, clientId, account, accountId } = await linked();
    await unlinkAdAccount(owner, accountId);
    expect(await listAdAccounts(owner, clientId)).toEqual([]);
    const jobs = await sys<{ status: string }>("SELECT status FROM jobs WHERE client_id = $1 AND type = 'ads.sync'", [
      clientId,
    ]);
    expect(jobs).toEqual([{ status: "cancelled" }]);
    expect((await listAvailableAccounts(owner)).map((a) => a.externalId)).toEqual([account.id]);
  });
});

describe("permissões e isolamento", () => {
  it("agências não veem nem mexem nas campanhas umas das outras", async () => {
    const a = await synced();
    const b = await newOrg();
    const [campaign] = await listCampaigns(a.owner);
    expect(await listCampaigns(b.owner)).toEqual([]);
    expect(await listAdAccounts(b.owner)).toEqual([]);
    expect(await listOpenDiagnoses(b.owner)).toEqual([]);
    expect(await listAvailableAccounts(b.owner)).toEqual([]);
    await expect(getCampaign(b.owner, campaign!.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(listCampaigns(b.owner, { clientId: a.clientId })).rejects.toBeInstanceOf(NotFoundError);
    await expect(monthlyAdTotals(b.owner, a.clientId, today().slice(0, 7))).rejects.toBeInstanceOf(NotFoundError);
    await expect(setDiagnosisStatus(b.owner, campaign!.diagnosisId!, "done")).rejects.toBeInstanceOf(NotFoundError);
    await expect(requestAdsSync(b.owner, a.accountId)).rejects.toBeInstanceOf(NotFoundError);
    await expect(unlinkAdAccount(b.owner, a.accountId)).rejects.toBeInstanceOf(NotFoundError);
    // O banco barra mesmo sem filtro na consulta.
    for (const table of ["ad_accounts", "ad_entities", "ad_metrics_daily", "ad_diagnoses", "client_ad_goals"])
      expect(await withTx(userCtx(b.owner.userId), (tx) => many(tx, `SELECT 1 FROM ${table}`))).toEqual([]);
    await expect(
      withTx(userCtx(b.owner.userId), (tx) =>
        tx.query(
          "INSERT INTO client_ad_goals (client_id, organization_id, result_type, currency) VALUES ($1, $2, 'lead', 'BRL')",
          [a.clientId, a.owner.organizationId],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("dentro da agência, cada pessoa só vê os clientes dela; a mesma conta não serve a dois clientes", async () => {
    const { owner, clientId, account } = await synced();
    const other = await createClient(owner, { name: "Outro cliente" });
    await expect(linkAdAccount(owner, other.id, account.id)).rejects.toBeInstanceOf(ValidationError);
    const editor = await addMember(owner, "editor");
    await updateMember(owner, editor.userId, { role: "editor", isActive: true, clientIds: [other.id] });
    const [campaign] = await listCampaigns(owner);
    expect(await listCampaigns(editor)).toEqual([]);
    await expect(getCampaign(editor, campaign!.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(getAdGoals(editor, clientId)).rejects.toBeInstanceOf(NotFoundError);
    expect(await getDiagnosisBriefing(editor, campaign!.diagnosisId!, null)).toBeNull();
    await updateMember(owner, editor.userId, { role: "editor", isActive: true, clientIds: [clientId] });
    expect(await listCampaigns(editor)).toHaveLength(2);
  });

  it("quem só visualiza vê os números, mas não muda nada", async () => {
    const { owner, clientId, account, accountId } = await synced();
    const viewer = await addMember(owner, "viewer");
    await updateMember(owner, viewer.userId, { role: "viewer", isActive: true, clientIds: [clientId] });
    const [campaign] = await listCampaigns(viewer);
    expect(campaign).toBeDefined();
    expect((await getCampaign(viewer, campaign!.id)).adsets).toHaveLength(1);
    const goals = { resultType: "lead" as const, currency: "BRL", targetCostPerResult: "20" };
    for (const attempt of [
      () => linkAdAccount(viewer, clientId, account.id),
      () => unlinkAdAccount(viewer, accountId),
      () => requestAdsSync(viewer, accountId),
      () => saveAdGoals(viewer, clientId, goals),
      () => setDiagnosisStatus(viewer, campaign!.diagnosisId!, "done"),
      () => explainDiagnosis(viewer, campaign!.diagnosisId!),
      () => listAvailableAccounts(viewer),
    ])
      await expect(attempt()).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("metas, verba e totais", () => {
  it("salvar a meta recalcula o veredito na hora", async () => {
    const { owner, clientId } = await synced();
    expect(await getAdGoals(owner, clientId)).toBeNull();
    await saveAdGoals(owner, clientId, {
      resultType: "lead",
      currency: "BRL",
      targetCostPerResult: "20,00",
      targetRoas: "",
      monthlyBudget: "6.000",
      thresholds: { attentionPct: "50", minCtr: "0.5" },
    });
    const goals = await getAdGoals(owner, clientId);
    expect(goals).toMatchObject({ targetCostPerResult: 20, monthlyBudget: 6000, targetRoas: null });
    expect(goals!.thresholds.attentionPct).toBe(50);
    // Só a regra diferente do padrão fica guardada.
    const [saved] = await sys<{ thresholds: unknown }>("SELECT thresholds FROM client_ad_goals WHERE client_id = $1", [
      clientId,
    ]);
    expect(saved!.thresholds).toEqual({ attentionPct: 50 });
    const rows = await listCampaigns(owner, { clientId });
    expect(rows.map((r) => [r.name, r.verdict, r.goal?.targetCostPerResult])).toEqual([
      ["Leads ruim", "ruim", 20],
      ["Leads boa", "boa", 20],
    ]);
    expect((await listCampaigns(owner, { clientId, verdict: "boa" })).map((r) => r.name)).toEqual(["Leads boa"]);
    expect((await getAdPacing(owner, clientId))?.monthlyBudget).toBe(6000);
    await expect(
      saveAdGoals(owner, clientId, { resultType: "lead", currency: "BRL", targetRoas: "3" }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      saveAdGoals(owner, clientId, { resultType: "lead", currency: "BRL", targetCostPerResult: "-5" }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      saveAdGoals(owner, clientId, { resultType: "lead", currency: "BRL", thresholds: { windowDays: "400" } }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("totais do mês somam as campanhas uma vez só, separados por moeda e tipo de resultado", async () => {
    const { owner, clientId } = await synced();
    const elapsed = Number(today().slice(8, 10));
    const totals = await monthlyAdTotals(owner, clientId, today().slice(0, 7));
    expect(totals).toMatchObject({ complete: false, through: today() });
    expect(totals.byCurrency).toEqual([
      {
        currency: "BRL",
        spend: elapsed * 200,
        conversionValue: 0,
        results: [{ type: "lead", count: elapsed * 12, spend: elapsed * 200, costPerResult: 200 / 12 }],
      },
    ]);
    // Mês passado inteiro dentro dos 90 dias: fechado.
    const last = addDays(`${today().slice(0, 7)}-01`, -1).slice(0, 7);
    expect((await monthlyAdTotals(owner, clientId, last)).complete).toBe(true);
    expect(await monthlyAdTotals(owner, clientId, "2020-01")).toMatchObject({ byCurrency: [], complete: false });
    await expect(monthlyAdTotals(owner, clientId, "2026-13")).rejects.toThrow();
  });
});

describe("investimento nos resultados", () => {
  it("usa o gasto lido da Meta no mês inteiro lido; o valor digitado vale primeiro", async () => {
    const { owner, clientId, accountId } = await synced();
    const now = currentMonth();
    const old = shiftMonth(now, -4);
    const spend = async () =>
      new Map((await getClientResults(owner, clientId, { months: 6 })).months.map((m) => [m.month, m.adSpend]));
    const [{ total }] = (await sys<{ total: number }>(
      `SELECT sum(m.spend)::float8 AS total FROM ad_metrics_daily m JOIN ad_entities e ON e.id = m.entity_id AND e.level = 'campaign'
       WHERE m.client_id = $1 AND to_char(m.date, 'YYYY-MM') = $2`,
      [clientId, now],
    )) as [{ total: number }];
    expect(total).toBeGreaterThan(0);
    expect((await spend()).get(now)).toEqual({ amount: total, source: "synced" });
    // Mês anterior ao início da leitura fica em branco, não com gasto pela metade.
    await sys(
      `INSERT INTO ad_metrics_daily (entity_id, date, organization_id, client_id, spend, result_type)
       SELECT entity_id, $2::date, organization_id, client_id, 50, result_type FROM ad_metrics_daily WHERE client_id = $1 LIMIT 1`,
      [clientId, `${old}-20`],
    );
    expect((await spend()).get(old)).toBeNull();

    const blank = Object.fromEntries(MONTHLY_FIELDS.map((f) => [f, null])) as MonthlyNumbers;
    await saveMonthlyNumbers(owner, clientId, now, { ...blank, adSpend: 9_000 });
    expect((await spend()).get(now)).toMatchObject({ amount: 9_000, source: "manual" });
    await saveMonthlyNumbers(owner, clientId, now, blank);
    // Conta em outra moeda não entra como se fosse real.
    await sys("UPDATE ad_accounts SET currency = 'USD' WHERE id = $1", [accountId]);
    expect((await spend()).get(now)).toBeNull();
  });
});

describe("diagnósticos", () => {
  it("feito e descartado ficam registrados, valem nos dias seguintes e podem ser reabertos", async () => {
    const { owner, clientId, accountId } = await synced();
    await saveAdGoals(owner, clientId, { resultType: "lead", currency: "BRL", targetCostPerResult: "20" });
    const [open] = await listOpenDiagnoses(owner, { clientId });
    expect(open).toMatchObject({ verdict: "ruim", campaignName: "Leads ruim", status: "open" });
    await setDiagnosisStatus(owner, open!.id, "done");
    expect(await listOpenDiagnoses(owner, { clientId })).toEqual([]);
    // Recalcular no mesmo dia não reabre.
    await diagnoseAccount(accountId);
    const [d] = await listDiagnoses(owner, open!.entityId);
    expect(d).toMatchObject({ status: "done", actedByName: "Pessoa Dona" });
    const actions = await sys<{ action: string }>(
      "SELECT action FROM audit_logs WHERE entity_id = $1 ORDER BY created_at",
      [open!.id],
    );
    expect(actions.map((x) => x.action)).toEqual(["ads.diagnosis_done"]);

    // No dia seguinte a mesma recomendação continua tratada; depois de alguns dias, volta a aparecer.
    const status = async (days: number) => {
      const now = new Date(Date.now() + days * DAY);
      await sys(
        `INSERT INTO ad_metrics_daily (entity_id, date, organization_id, client_id, spend, impressions, link_clicks, clicks, results, result_type)
         SELECT entity_id, $2::date, organization_id, client_id, spend, impressions, link_clicks, clicks, results, result_type
         FROM ad_metrics_daily WHERE client_id = $1 AND date = $3::date ON CONFLICT DO NOTHING`,
        [clientId, addDays(today(), days), today()],
      );
      await diagnoseAccount(accountId, now);
      return (await listDiagnoses(owner, open!.entityId))[0]!;
    };
    expect(await status(1)).toMatchObject({ status: "done", date: today() });
    await status(2);
    await status(3);
    const later = await status(4);
    expect(later).toMatchObject({ status: "open", date: addDays(today(), 3) });
    await setDiagnosisStatus(owner, later.id, "dismissed");
    await setDiagnosisStatus(owner, later.id, "open");
    expect((await listDiagnoses(owner, open!.entityId))[0]).toMatchObject({ status: "open", actedAt: null });
  });

  it("a campanha abre com conjuntos, anúncios e a série diária; dia sem número fica vazio", async () => {
    const { owner } = await synced();
    const [row] = await listCampaigns(owner);
    await sys("DELETE FROM ad_metrics_daily WHERE entity_id = $1 AND date = $2::date", [row!.id, addDays(today(), -3)]);
    const d = await getCampaign(owner, row!.id, "14");
    expect(d.daily).toHaveLength(14);
    expect(d.daily.filter((x) => x.metrics === null).map((x) => x.date)).toEqual([addDays(today(), -3)]);
    expect(d.adsets).toHaveLength(1);
    expect(d.ads[0]).toMatchObject({
      creativeTitle: "Agende já",
      thumbnailUrl: "https://scontent.example/a.jpg",
      reach: 14_000,
    });
    expect(d.diagnosis?.id).toBe(row!.diagnosisId);
    expect(d.evaluation.verdict).toBe(d.diagnosis!.verdict);
    await expect(getCampaign(owner, crypto.randomUUID())).rejects.toBeInstanceOf(NotFoundError);
    await expect(getCampaign(owner, "nao-e-uuid")).rejects.toBeInstanceOf(NotFoundError);
  });

  it("explicação da IA: guardada, sem números inventados, e a ideia vira briefing sem custo interno", async () => {
    const { owner, clientId } = await synced();
    await saveAdGoals(owner, clientId, { resultType: "lead", currency: "BRL", targetCostPerResult: "20" });
    const [open] = await listOpenDiagnoses(owner, { clientId });
    const provider = new FakeProvider();
    setProviderOverride(provider);
    const ai = await explainDiagnosis(owner, open!.id);
    expect(ai.ideas).toHaveLength(1);
    const sent = JSON.stringify(provider.requests[0]);
    expect(sent).toContain("dados_da_campanha");
    expect(sent).not.toContain(TOKEN);
    expect((await listDiagnoses(owner, open!.entityId))[0]!.ai?.explanation).toBe(ai.explanation);

    // "Explicar de novo" pede outra resposta, sem reaproveitar a guardada.
    await explainDiagnosis(owner, open!.id);
    expect(provider.requests).toHaveLength(2);

    const idea = await getDiagnosisBriefing(owner, open!.id, 0);
    expect(idea).toMatchObject({ clientId, title: "Ideia de demonstração" });
    expect(idea!.text).toContain("Agende já");
    const plain = await getDiagnosisBriefing(owner, open!.id, null);
    expect(plain!.text).toContain("Leads ruim");
    for (const t of [idea!.text, plain!.text]) expect(t).not.toMatch(/R\$|\d+%/);
    expect(await getDiagnosisBriefing(owner, "invalido", null)).toBeNull();
  });

  it("resposta com número inventado é recusada e o diagnóstico por regras continua", async () => {
    const { owner } = await synced();
    const [row] = await listCampaigns(owner);
    const provider = new FakeProvider();
    const original = provider.generateStructured.bind(provider);
    provider.generateStructured = async (req) => {
      const r = await original(req);
      return { ...r, data: { ...(r.data as object), explanation: "A média do setor é R$ 9.999,99." } as never };
    };
    setProviderOverride(provider);
    await expect(explainDiagnosis(owner, row!.diagnosisId!)).rejects.toMatchObject({ code: "ai_rejected" });
    const { ai, attempts } = await withTx(systemCtx("teste"), (tx) =>
      one<{ ai: unknown; attempts: number }>(tx, "SELECT ai, ai_attempts AS attempts FROM ad_diagnoses WHERE id = $1", [
        row!.diagnosisId,
      ]),
    );
    expect(ai).toBeNull();
    expect(attempts).toBe(1);
  });
});
