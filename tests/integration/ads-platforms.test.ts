import { afterEach, describe, expect, it } from "vitest";
import { many, systemCtx, userCtx, withTx } from "../../src/server/db";
import { ConflictError, ValidationError } from "../../src/server/errors";
import type { AuthContext } from "../../src/server/auth/types";
import { setSocialFetch } from "../../src/server/integrations/social/http";
import { processNextJob } from "../../src/server/jobs/worker";
import { linkAdAccount, listAdAccounts } from "../../src/server/services/ads-accounts";
import { requestAdAction } from "../../src/server/services/ads-actions";
import { getCampaign, linkedPlatforms, listCampaigns } from "../../src/server/services/ads-campaigns";
import {
  adsConnectionState,
  connectSystemUser,
  finishAdsLogin,
  listAdsConnections,
  listAvailableAccounts,
  startAdsLogin,
} from "../../src/server/services/ads-connections";
import { requestAdsSync } from "../../src/server/services/ads-sync";
import { createClient } from "../../src/server/services/clients";
import { saveAppCredentials } from "../../src/server/services/integration-apps";
import { newOrg } from "./helpers";
import { bodyOf, fakeFetch } from "../support/fake-fetch";
import { googleAdsRoutes, type FakeGoogleAccount } from "../support/fake-google-ads";
import { metaAdsLoginRoutes } from "../support/fake-meta-ads";
import { tiktokAdsRoutes, type FakeTikTokAccount } from "../support/fake-tiktok-ads";

afterEach(() => setSocialFetch(undefined));

let seq = 7_000_000;
const number = () => String(++seq);
const sys = <T extends object>(sql: string, args: unknown[] = []) =>
  withTx(systemCtx("teste"), (tx) => many<T>(tx, sql, args));

async function drain() {
  while (await processNextJob("teste-plataformas")) {
    // processa a fila
  }
}

async function googleLogin(owner: AuthContext, account: FakeGoogleAccount) {
  await saveAppCredentials(owner, "google", { publicId: "app.apps.googleusercontent.com", secret: "segredo-google" });
  const url = new URL(await startAdsLogin(owner, { platform: "google" }));
  const fake = fakeFetch(googleAdsRoutes(account));
  setSocialFetch(fake.fn);
  const result = await finishAdsLogin(owner, { code: "codigo", state: url.searchParams.get("state") });
  return { url, fake, result };
}

async function google(over: Partial<FakeGoogleAccount> = {}) {
  const { owner } = await newOrg();
  const client = await createClient(owner, { name: "Clínica Google" });
  const account: FakeGoogleAccount = {
    id: number(),
    manager: number(),
    campaigns: [
      {
        id: "801",
        name: "Pesquisa",
        spend: 100,
        conversions: { SUBMIT_LEAD_FORM: 8, PHONE_CALL_LEAD: 2 },
        share: { share: 0.5, lostBudget: 0.3, lostRank: 0.2 },
      },
      {
        id: "802",
        name: "Loja",
        spend: 60,
        conversions: { PURCHASE: 1 },
        bidding: "TARGET_ROAS",
        channel: "PERFORMANCE_MAX",
      },
    ],
    terms: [
      { campaign: "801", term: "clínica perto de mim", spend: 90, conversions: 12 },
      { campaign: "801", term: "curso de estética grátis", spend: 40, conversions: 0 },
      { campaign: "801", term: "vaga clínica", spend: 15, conversions: 0, status: "EXCLUDED" },
    ],
    ...over,
  };
  const login = await googleLogin(owner, account);
  const { accountId } = await linkAdAccount(owner, client.id, account.id, "google");
  return { owner, clientId: client.id, account, accountId, ...login };
}

describe("Google Ads", () => {
  it("login com PKCE: guarda só o acesso que renova, criptografado, e acha a conta pelo administrador", async () => {
    const { owner, url, fake, result, account } = await google();
    expect(url.host).toBe("accounts.google.com");
    expect(url.searchParams.get("scope")).toContain("auth/adwords");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("redirect_uri")).toMatch(/\/api\/conexoes\/google\/retorno$/);
    const exchange = bodyOf(fake.calls.find((c) => c.url.host === "oauth2.googleapis.com")!.init);
    expect(exchange.code_verifier!.length).toBeGreaterThan(40);
    expect(result.message).toContain("Google Ads: conectado como anuncios@agencia.test");
    const [row] = await sys<{ token_sealed: string; platform: string; accounts: Array<{ id: string; via: string }> }>(
      "SELECT token_sealed, platform, accounts FROM ad_connections WHERE organization_id = $1",
      [owner.organizationId],
    );
    expect(row!.platform).toBe("google");
    expect(row!.token_sealed).not.toContain("renovacao");
    expect(row!.accounts).toMatchObject([{ id: account.id, via: account.manager }]);
    const state = await adsConnectionState(owner);
    expect(state).toMatchObject({
      connected: true,
      platforms: { google: { connected: true }, meta: { connected: false } },
    });
  });

  it("lê 90 dias, com resultado por campanha, verba em reais e sem alcance", async () => {
    const { owner, clientId, account, fake } = await google();
    await drain();
    expect(await listAdAccounts(owner, clientId)).toMatchObject([
      { platform: "google", syncStatus: "ok", lastError: null, canChange: false },
    ]);
    const rows = await listCampaigns(owner, { clientId });
    const search = rows.find((r) => r.name === "Pesquisa")!;
    expect(search).toMatchObject({
      platform: "google",
      objective: "SEARCH",
      resultType: "lead",
      effectiveStatus: "ACTIVE",
      dailyBudget: 80,
      reach: null,
      frequency: null,
    });
    expect(search.totals).toMatchObject({ spend: 700, results: 70, impressions: 7000, linkClicks: 350 });
    const shop = rows.find((r) => r.name === "Loja")!;
    expect(shop.resultType).toBe("purchase");
    expect(shop.totals).toMatchObject({ results: 7, conversionValue: 1400 });
    const levels = await sys<{ level: string; days: number }>(
      `SELECT e.level, count(*)::int AS days FROM ad_entities e JOIN ad_metrics_daily m ON m.entity_id = e.id JOIN ad_accounts a ON a.id = e.ad_account_id
       WHERE a.external_id = $1 GROUP BY e.level ORDER BY e.level`,
      [account.id],
    );
    expect(levels).toEqual([
      { level: "ad", days: 182 },
      { level: "adset", days: 182 },
      { level: "campaign", days: 182 },
    ]);
    // Toda consulta passa pela conta de administrador.
    const search1 = fake.calls.filter((c) => c.url.pathname.includes(`customers/${account.id}/`));
    expect(search1.length).toBeGreaterThan(5);
    expect(search1.every((c) => new Headers(c.init.headers).get("login-customer-id") === account.manager)).toBe(true);
  });

  it("mostra a presença nas buscas e os termos que gastam sem converter", async () => {
    const { owner, clientId, account, accountId } = await google();
    await drain();
    const row = (await listCampaigns(owner, { clientId })).find((r) => r.name === "Pesquisa")!;
    const detail = await getCampaign(owner, row.id);
    expect(detail.search!.share!.share).toBeCloseTo(50);
    expect(detail.search!.share!.lostBudget).toBeCloseTo(30);
    expect(detail.evaluation.signals.map((s) => s.id)).toContain("budget_limited");
    expect(detail.search!.terms).toMatchObject({ total: 3, wasted: 40, wastedTerms: 1 });
    expect(detail.search!.terms!.rows[0]).toMatchObject({ term: "clínica perto de mim", costPerConversion: 7.5 });
    expect(detail.ads[0]!.creativeTitle).toBe("Clínica no Centro | Agende hoje");

    // A próxima leitura troca a lista: termo que sumiu não fica para trás.
    account.terms = [{ campaign: "801", term: "clínica centro", spend: 5, conversions: 0 }];
    setSocialFetch(fakeFetch(googleAdsRoutes(account)).fn);
    await requestAdsSync(owner, accountId);
    await drain();
    expect((await getCampaign(owner, row.id)).search!.terms!.rows.map((t) => t.term)).toEqual(["clínica centro"]);

    const other = await newOrg();
    const seen = await withTx(userCtx(other.owner.userId), (tx) => many(tx, "SELECT term FROM ad_search_terms"));
    expect(seen).toEqual([]);
  });

  it("acesso removido no Google pede nova conexão; mudança pela tela é recusada", async () => {
    const { owner, clientId, accountId } = await google();
    await drain();
    const row = (await listCampaigns(owner, { clientId }))[0]!;
    await expect(requestAdAction(owner, { entityId: row.id, kind: "pause" })).rejects.toThrow(ConflictError);
    setSocialFetch(
      fakeFetch([{ method: "POST", match: /oauth2/, reply: () => ({ status: 400, json: { error: "invalid_grant" } }) }])
        .fn,
    );
    await requestAdsSync(owner, accountId);
    await drain();
    expect((await adsConnectionState(owner)).platforms.google).toMatchObject({
      connected: false,
      needsReconnect: true,
    });
    expect((await listAdsConnections(owner))[0]!.lastError).toContain("Google Ads");
    expect((await listAdAccounts(owner, clientId))[0]).toMatchObject({ connected: false });
  });

  it("limite de uso faz uma pausa e a leitura continua depois", async () => {
    const { owner, clientId, account } = await google();
    let refused = 0;
    setSocialFetch(
      fakeFetch(
        googleAdsRoutes(account, {
          intercept: (q) =>
            q.includes("cost_micros") && refused++ === 0
              ? { status: 429, json: { error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Too many" } } }
              : null,
        }),
      ).fn,
    );
    await drain();
    expect((await listAdAccounts(owner, clientId))[0]!.syncStatus).toBe("syncing");
    await sys("UPDATE jobs SET run_after = now() WHERE organization_id = $1 AND status = 'queued' RETURNING id", [
      owner.organizationId,
    ]);
    await drain();
    expect((await listAdAccounts(owner, clientId))[0]!.syncStatus).toBe("ok");
  });

  it("recusa login sem a permissão do Google Ads", async () => {
    const { owner } = await newOrg();
    await saveAppCredentials(owner, "google", { publicId: "app.apps.googleusercontent.com", secret: "segredo-google" });
    const state = new URL(await startAdsLogin(owner, { platform: "google" })).searchParams.get("state");
    setSocialFetch(
      fakeFetch([
        {
          method: "POST",
          match: /oauth2/,
          reply: () => ({ json: { access_token: "x", refresh_token: "y", scope: "openid email" } }),
        },
      ]).fn,
    );
    await expect(finishAdsLogin(owner, { code: "c", state })).rejects.toBeInstanceOf(ValidationError);
  });
});

async function tiktok(campaigns?: FakeTikTokAccount["campaigns"]) {
  const { owner } = await newOrg();
  const client = await createClient(owner, { name: "Loja TikTok" });
  await saveAppCredentials(owner, "tiktok_ads", { publicId: "7001", secret: "segredo-tiktok-ads" });
  const url = new URL(await startAdsLogin(owner, { platform: "tiktok" }));
  const account: FakeTikTokAccount = {
    id: number(),
    campaigns: campaigns ?? [
      { id: "901", name: "Vendas", spend: 100, results: 4 },
      { id: "902", name: "Visualizações", spend: 50, results: 900, goal: "ENGAGED_VIEW", event: "" },
    ],
  };
  const fake = fakeFetch(tiktokAdsRoutes(account));
  setSocialFetch(fake.fn);
  const result = await finishAdsLogin(owner, { code: "codigo", state: url.searchParams.get("state") });
  const { accountId } = await linkAdAccount(owner, client.id, account.id, "tiktok");
  return { owner, clientId: client.id, account, accountId, url, fake, result };
}

describe("TikTok Ads", () => {
  it("login pelo app próprio e leitura com resultado, vendas e alcance do período", async () => {
    const { owner, clientId, url, result, fake } = await tiktok();
    expect(url.origin + url.pathname).toBe("https://business-api.tiktok.com/portal/auth");
    expect(url.searchParams.get("redirect_uri")).toMatch(/\/api\/conexoes\/tiktok_ads\/retorno$/);
    expect(result.message).toContain("TikTok Ads: conectado como Agência TikTok");
    await drain();
    const rows = await listCampaigns(owner, { clientId });
    const sales = rows.find((r) => r.name.startsWith("Vendas"))!;
    expect(sales).toMatchObject({ platform: "tiktok", resultType: "purchase", dailyBudget: 120.5, reach: 7000 });
    expect(sales.totals).toMatchObject({
      spend: 700,
      results: 28,
      linkClicks: 420,
      clicks: 630,
      conversionValue: 4200,
    });
    expect(sales.frequency).toBe(4);
    const views = rows.find((r) => r.name.startsWith("Visualizações"))!;
    expect(views).toMatchObject({ resultType: "video_view" });
    expect(views.totals.results).toBe(6300);
    const detail = await getCampaign(owner, sales.id);
    expect(detail.search).toBeNull();
    expect(detail.adsets).toHaveLength(1);
    expect(detail.ads[0]!.creativeBody).toBe("Veja a coleção nova");
    // Nenhum relatório pede mais de 30 dias por dia.
    for (const c of fake.calls.filter(
      (x) =>
        x.url.pathname.includes("/report/") && (x.url.searchParams.get("dimensions") ?? "").includes("stat_time_day"),
    )) {
      const days =
        (Date.parse(c.url.searchParams.get("end_date")!) - Date.parse(c.url.searchParams.get("start_date")!)) /
        86_400_000;
      expect(days).toBeLessThan(30);
    }
  });

  it("acesso removido no TikTok pede nova conexão", async () => {
    const { owner, account, accountId } = await tiktok();
    await drain();
    setSocialFetch(
      fakeFetch(
        tiktokAdsRoutes(account, {
          intercept: () => ({ json: { code: 40105, message: "Access token is incorrect" } }),
        }),
      ).fn,
    );
    await requestAdsSync(owner, accountId);
    await drain();
    expect((await adsConnectionState(owner)).platforms.tiktok.needsReconnect).toBe(true);
  });
});

describe("várias plataformas juntas", () => {
  it("contas com o mesmo número em plataformas diferentes não se confundem", async () => {
    const { owner, account, clientId } = await google();
    await saveAppCredentials(owner, "meta", { publicId: "1234567890", secret: "segredo-do-app-meta" });
    setSocialFetch(fakeFetch(metaAdsLoginRoutes([{ id: account.id, name: "Mesmo número" }])).fn);
    await connectSystemUser(owner, "EAAtokendosistema012345678901234567890123456789");
    expect(await listAvailableAccounts(owner)).toMatchObject([{ platform: "meta", externalId: account.id }]);
    await linkAdAccount(owner, clientId, account.id, "meta");
    expect((await listAdAccounts(owner, clientId)).map((a) => a.platform).sort()).toEqual(["google", "meta"]);
    expect(await linkedPlatforms(owner)).toEqual(["meta", "google"]);
    expect(await listCampaigns(owner, { platform: "tiktok" })).toEqual([]);
  });
});
