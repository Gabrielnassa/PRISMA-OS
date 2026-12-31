import crypto from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { AdsRateLimitError } from "../../src/server/integrations/ads-reader";
import {
  inspectToken,
  META_ADS_SCOPES,
  metaAdsAuthUrl,
  MetaAdsClient,
  readUsage,
} from "../../src/server/integrations/meta-ads";
import { setSocialFetch } from "../../src/server/integrations/social/http";
import { IntegrationError } from "../../src/server/errors";
import { bodyOf, fakeFetch, type FakeReply, type FakeRoute } from "../support/fake-fetch";

afterEach(() => setSocialFetch(undefined));

const TOKEN = "token-secreto-que-nunca-aparece";
const client = () => new MetaAdsClient({ token: TOKEN, appSecret: "segredo-do-app", version: "v27.0" });

function mock(routes: FakeRoute[]) {
  const f = fakeFetch(routes);
  setSocialFetch(f.fn);
  return f;
}

const graphError = (error: Record<string, unknown>, status = 400, headers = {}): FakeReply => ({
  status,
  headers,
  json: { error },
});

async function failure(reply: FakeReply): Promise<IntegrationError> {
  mock([{ match: /.*/, reply: () => reply }]);
  const err = await client()
    .dailyInsights("1", "campaign", { since: "2026-12-01", until: "2026-12-07" }, null)
    .catch((e: unknown) => e);
  expect(err).toBeInstanceOf(IntegrationError);
  return err as IntegrationError;
}

describe("chamadas à API de Marketing", () => {
  it("pede só leitura no login e usa a versão configurada", () => {
    expect(META_ADS_SCOPES).toEqual(["ads_read", "business_management"]);
    const url = new URL(
      metaAdsAuthUrl({ appId: "123", redirectUri: "https://p.example/r", state: "ads.x", version: "v27.0" }),
    );
    expect(url.pathname).toBe("/v27.0/dialog/oauth");
    expect(url.searchParams.get("scope")).toBe("ads_read,business_management");
    expect(url.searchParams.get("state")).toBe("ads.x");
  });

  it("manda o token no cabeçalho, nunca na URL, com appsecret_proof em toda chamada", async () => {
    const { calls } = mock([
      { match: /act_1\/insights/, reply: () => ({ json: { data: [] } }) },
      { method: "POST", match: /act_1\/insights/, reply: () => ({ json: { report_run_id: "99" } }) },
      { match: /\/99\?/, reply: () => ({ json: { async_status: "Job Running", async_percent_completion: 10 } }) },
    ]);
    const c = client();
    const range = { since: "2026-12-01", until: "2026-12-07" };
    await c.dailyInsights("1", "campaign", range, null);
    expect(await c.reports.start("1", "ad", range)).toBe("99");
    expect(await c.reports.status("99")).toBe("running");
    const proof = crypto.createHmac("sha256", "segredo-do-app").update(TOKEN).digest("hex");
    for (const call of calls) {
      expect(call.url.href).toContain("https://graph.facebook.com/v27.0/");
      expect(call.url.href).not.toContain(TOKEN);
      expect(new Headers(call.init.headers).get("authorization")).toBe(`Bearer ${TOKEN}`);
      const sent = call.method === "POST" ? bodyOf(call.init) : Object.fromEntries(call.url.searchParams);
      expect(sent.appsecret_proof).toBe(proof);
      expect(JSON.stringify(sent)).not.toContain(TOKEN);
    }
    const first = Object.fromEntries(calls[0]!.url.searchParams);
    expect(first).toMatchObject({ level: "campaign", time_increment: "1", time_range: JSON.stringify(range) });
  });

  it("segue as páginas pelo cursor, sem usar a URL devolvida, e para num cursor repetido", async () => {
    const { calls } = mock([
      {
        match: /act_1\/campaigns/,
        reply: (url) => {
          const after = url.searchParams.get("after");
          if (!after)
            return {
              json: {
                data: [{ id: "10", name: "A" }],
                paging: { cursors: { after: "c1" }, next: "https://malicioso.example/?access_token=x" },
              },
            };
          return {
            json: { data: [{ id: "11", name: "B" }], paging: { cursors: { after: "c1" }, next: "https://x.example" } },
          };
        },
      },
    ]);
    const c = client();
    const one = await c.entities("1", "campaign", null);
    expect(one).toMatchObject({ rows: [{ id: "10" }], after: "c1" });
    const two = await c.entities("1", "campaign", one.after);
    expect(two).toMatchObject({ rows: [{ id: "11" }], after: null });
    expect(calls.map((x) => x.url.host)).toEqual(["graph.facebook.com", "graph.facebook.com"]);
  });

  it("lê ações, valores, vídeo e nomes de uma linha de números", async () => {
    mock([
      {
        match: /act_1\/insights/,
        reply: () => ({
          json: {
            data: [
              {
                adset_id: "20",
                adset_name: "Conjunto",
                campaign_id: "10",
                date_start: "2026-12-01",
                date_stop: "2026-12-01",
                spend: "12.34",
                impressions: "1000",
                reach: "800",
                frequency: "1.25",
                clicks: "40",
                inline_link_clicks: "30",
                actions: [
                  { action_type: "lead", value: "3" },
                  { action_type: "video_view", value: "120" },
                ],
                action_values: [{ action_type: "omni_purchase", value: "99.9" }],
                video_thruplay_watched_actions: [{ action_type: "video_view", value: "15" }],
              },
              { adset_name: "linha sem código é ignorada", date_start: "2026-12-01", date_stop: "2026-12-01" },
            ],
          },
        }),
      },
    ]);
    const { rows } = await client().dailyInsights("1", "adset", { since: "2026-12-01", until: "2026-12-01" }, null);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      entityId: "20",
      parentId: "10",
      spend: 12.34,
      impressions: 1000,
      reach: 800,
      linkClicks: 30,
      video3s: 120,
      thruplays: 15,
      actions: { lead: 3, video_view: 120 },
      values: { omni_purchase: 99.9 },
    });
  });

  it("junta as contas do usuário e da empresa sem repetir; sem permissão na empresa, segue com as do usuário", async () => {
    const own = {
      account_id: "1",
      name: "Zeta",
      currency: "BRL",
      timezone_name: "America/Sao_Paulo",
      account_status: 1,
    };
    const shared = { account_id: "2", name: "Alfa", currency: "USD", timezone_name: "America/New_York" };
    mock([
      { match: /me\/adaccounts/, reply: () => ({ json: { data: [own] } }) },
      { match: /me\/businesses/, reply: () => ({ json: { data: [{ id: "77" }] } }) },
      { match: /77\/client_ad_accounts/, reply: () => ({ json: { data: [shared, own] } }) },
      { match: /77\/owned_ad_accounts/, reply: () => graphError({ code: 200, message: "sem acesso" }, 403) },
    ]);
    expect((await client().adAccounts()).map((a) => [a.id, a.name, a.currency])).toEqual([
      ["2", "Alfa", "USD"],
      ["1", "Zeta", "BRL"],
    ]);
  });
});

describe("limites de uso", () => {
  it("lê os cabeçalhos de uso, cada um na sua unidade", () => {
    const h = (o: Record<string, unknown>) =>
      new Headers(Object.fromEntries(Object.entries(o).map(([k, v]) => [k, JSON.stringify(v)])));
    const business = readUsage(
      h({
        "X-Business-Use-Case-Usage": {
          "77": [{ type: "ads_insights", call_count: 95, total_cputime: 20, estimated_time_to_regain_access: 7 }],
        },
      }),
    );
    // Minutos viram segundos.
    expect(business).toMatchObject({ pct: 95, waitSeconds: 420 });
    expect(readUsage(h({ "X-Ad-Account-Usage": { acc_id_util_pct: 90, reset_time_duration: 45 } }))).toMatchObject({
      pct: 90,
      waitSeconds: 45,
    });
    expect(readUsage(h({ "X-Ad-Account-Usage": { acc_id_util_pct: 10, reset_time_duration: 45 } })).waitSeconds).toBe(
      0,
    );
    expect(readUsage(h({ "x-fb-ads-insights-throttle": { app_id_util_pct: 12, acc_id_util_pct: 60 } })).pct).toBe(60);
    expect(readUsage(new Headers({ "x-app-usage": "isto não é json" }))).toEqual({
      pct: 0,
      waitSeconds: 0,
      tier: null,
    });
  });

  it("pede pausa antes de estourar a cota", async () => {
    mock([
      {
        match: /insights/,
        reply: (_u, _i, n) => ({
          json: { data: [] },
          headers: { "x-app-usage": JSON.stringify({ call_count: n === 1 ? 40 : 90 }) },
        }),
      },
    ]);
    const c = client();
    const range = { since: "2026-12-01", until: "2026-12-01" };
    await c.dailyInsights("1", "ad", range, null);
    expect(c.pauseSeconds()).toBe(0);
    await c.dailyInsights("1", "ad", range, null);
    expect(c.pauseSeconds()).toBe(300);
  });

  it.each([4, 17, 32, 613, 80000, 80003, 80004, 80014])("código %i vira espera, não falha", async (code) => {
    const err = await failure(
      graphError({ code, message: "limit" }, 400, {
        "x-business-use-case-usage": JSON.stringify({ "1": [{ estimated_time_to_regain_access: 20 }] }),
      }),
    );
    expect(err).toBeInstanceOf(AdsRateLimitError);
    expect((err as AdsRateLimitError).retryAfterSeconds).toBe(1200);
    expect(err.retryable).toBe(true);
  });
});

describe("erros", () => {
  it.each([102, 190])("código %i: conexão precisa ser refeita, sem nova tentativa", async (code) => {
    const err = await failure(graphError({ code, message: `Error validating ${TOKEN}` }, 401));
    expect(err).toMatchObject({ code: "token_invalid", retryable: false });
    expect(err.message).not.toContain(TOKEN);
  });

  it("dados demais, permissão, falha passageira e resposta que não é JSON", async () => {
    expect((await failure(graphError({ code: 100, error_subcode: 1487534 }))).code).toBe("too_much_data");
    expect(
      (await failure(graphError({ code: 1, message: "Please reduce the amount of data you're asking for" }, 500))).code,
    ).toBe("too_much_data");
    const denied = await failure(graphError({ code: 200, error_user_msg: "Sem acesso à conta." }, 403));
    expect(denied).toMatchObject({ code: "permission", retryable: false });
    expect(denied.message).toContain("revisão do app");
    expect(await failure(graphError({ code: 2, is_transient: true }, 500))).toMatchObject({ retryable: true });
    expect(await failure(graphError({ code: 100, message: "campo inválido" }))).toMatchObject({ retryable: false });
    expect(await failure({ status: 502, text: "<html>Bad gateway</html>" })).toMatchObject({ retryable: true });
  });

  it("confere o token com as chaves do app e distingue chave errada de token vencido", async () => {
    mock([
      {
        match: /debug_token/,
        reply: () => ({
          json: { data: { app_id: "123", user_id: "9", is_valid: true, scopes: ["ads_read"], expires_at: 0 } },
        }),
      },
    ]);
    const o = { token: TOKEN, appId: "123", appSecret: "segredo-do-app", version: "v27.0" };
    expect(await inspectToken(o)).toMatchObject({ valid: true, appId: "123", expiresAt: null });
    mock([{ match: /debug_token/, reply: () => graphError({ code: 190, message: "x" }) }]);
    await expect(inspectToken(o)).rejects.toMatchObject({ code: "app_keys" });
  });
});
