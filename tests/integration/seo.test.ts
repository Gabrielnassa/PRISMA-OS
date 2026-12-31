import { afterEach, describe, expect, it } from "vitest";
import { many, systemCtx, withTx } from "../../src/server/db";
import { ConflictError, ForbiddenError, RateLimitError, ValidationError } from "../../src/server/errors";
import type { AuthContext } from "../../src/server/auth/types";
import { addDays, dateInTimeZone } from "../../src/lib/ads/dates";
import { setSocialFetch } from "../../src/server/integrations/social/http";
import { processNextJob } from "../../src/server/jobs/worker";
import { createClient } from "../../src/server/services/clients";
import { saveAppCredentials } from "../../src/server/services/integration-apps";
import {
  enqueueDueSeoSyncs,
  getSeo,
  linkSite,
  listSeo,
  requestSeoSync,
  unlinkSite,
} from "../../src/server/services/seo";
import {
  finishSeoLogin,
  listAvailableSites,
  listSeoConnections,
  seoConnectionState,
  startSeoLogin,
} from "../../src/server/services/seo-connections";
import { addMember, giveAccess, newOrg } from "./helpers";
import { fakeFetch } from "../support/fake-fetch";
import { searchConsoleRoutes, type FakeSearchConsole } from "../support/fake-search-console";

afterEach(() => setSocialFetch(undefined));

const SITE = "sc-domain:clinica.test";
const UNTIL = addDays(dateInTimeZone(new Date(), "America/Los_Angeles"), -3);
const site = (over: Partial<FakeSearchConsole> = {}): FakeSearchConsole => ({
  sites: [
    { siteUrl: SITE, permissionLevel: "siteOwner" },
    { siteUrl: "https://outro.test/", permissionLevel: "siteFullUser" },
    { siteUrl: "https://sem-acesso.test/", permissionLevel: "siteUnverifiedUser" },
  ],
  until: UNTIL,
  days: 70,
  perDay: { clicks: 10, impressions: 400, position: 8 },
  ai: { clicks: 1, impressions: 50 },
  queries: [
    {
      q: "clínica perto de mim",
      now: { clicks: 40, impressions: 1200, position: 6.4 },
      before: { clicks: 30, impressions: 1000, position: 8.1 },
      pages: [
        { url: "https://clinica.test/", impressions: 1100 },
        { url: "https://clinica.test/contato", impressions: 100 },
      ],
    },
    { q: "clínica teste", now: { clicks: 60, impressions: 90, position: 1 } },
  ],
  pages: [
    {
      url: "https://clinica.test/blog",
      now: { clicks: 20, impressions: 500, position: 9 },
      before: { clicks: 50, impressions: 700, position: 5 },
    },
  ],
  ...over,
});

async function drain() {
  while (await processNextJob("teste-seo")) {
    // processa a fila
  }
}

async function login(owner: AuthContext, data: FakeSearchConsole, o: Parameters<typeof searchConsoleRoutes>[1] = {}) {
  await saveAppCredentials(owner, "google", { publicId: "app.apps.googleusercontent.com", secret: "segredo-google" });
  const url = new URL(await startSeoLogin(owner));
  const fake = fakeFetch(searchConsoleRoutes(data, o));
  setSocialFetch(fake.fn);
  const state = url.searchParams.get("state");
  return { url, fake, state, result: await finishSeoLogin(owner, { code: "codigo", state }) };
}

async function linked(data = site(), o: Parameters<typeof searchConsoleRoutes>[1] = {}) {
  const { owner } = await newOrg();
  const client = await createClient(owner, { name: "Clínica Teste" });
  const session = await login(owner, data, o);
  const { siteId } = await linkSite(owner, client.id, SITE);
  return { owner, clientId: client.id, siteId, ...session };
}

describe("Search Console", () => {
  it("o login pede só leitura, vale uma vez e o acesso fica criptografado", async () => {
    const { owner } = await newOrg();
    const { url, state, result } = await login(owner, site());
    expect(url.searchParams.get("scope")).toBe("openid email https://www.googleapis.com/auth/webmasters.readonly");
    expect(url.searchParams.get("redirect_uri")).toMatch(/\/api\/conexoes\/google\/retorno$/);
    expect(state).toMatch(/^seo\./);
    expect(result.message).toContain("conectado como seo@agencia.test. 2 sites encontrados");
    await expect(finishSeoLogin(owner, { code: "codigo", state })).rejects.toBeInstanceOf(ConflictError);
    const rows = await withTx(systemCtx("teste"), (tx) =>
      many<{ token_sealed: string }>(tx, "SELECT token_sealed FROM seo_connections WHERE organization_id = $1", [
        owner.organizationId,
      ]),
    );
    expect(rows[0]!.token_sealed).not.toContain("renovacao");
    // Site sem permissão confirmada não aparece.
    expect((await listAvailableSites(owner)).map((s) => s.siteUrl)).toEqual(["https://outro.test/", SITE]);
  });

  it("sem a permissão marcada, a conexão não é guardada", async () => {
    const { owner } = await newOrg();
    await expect(login(owner, site(), { scope: "openid email" })).rejects.toThrow("não liberou o Search Console");
    expect(await seoConnectionState(owner)).toEqual({ appReady: true, connected: false, needsReconnect: false });
  });

  it("lê totais, buscas, páginas e respostas por IA, e aponta o que melhorar", async () => {
    const { owner, clientId, fake } = await linked();
    await drain();
    const d = (await getSeo(owner, clientId))!;
    expect(d.site).toMatchObject({ name: "clinica.test", syncStatus: "ok", connected: true, dataUntil: UNTIL });
    expect(d.window).toMatchObject({ since: addDays(UNTIL, -27), until: UNTIL });
    expect(d.now).toEqual({ clicks: 280, impressions: 11_200, position: 8 });
    expect(d.before.clicks).toBe(280);
    expect(d.ai!.now).toEqual({ clicks: 28, impressions: 1400, position: null });
    expect(d.weeks).toHaveLength(10);
    expect(d.weeks.at(-1)).toMatchObject({ until: UNTIL, clicks: 70 });
    expect(d.queries[1]).toMatchObject({ value: "clínica perto de mim", prevClicks: 30, prevPosition: 8.1 });
    // 60 dos 100 cliques listados vieram do nome do cliente.
    expect(d.brandShare).toBe(0.6);
    expect(d.opportunities).toMatchObject([
      { kind: "falling", subject: "/blog" },
      { kind: "climb", subject: "clínica perto de mim", page: "https://clinica.test/" },
    ]);
    expect(await listSeo(owner)).toMatchObject([{ clientName: "Clínica Teste", now: { clicks: 280 } }]);
    const urls = fake.calls.filter((c) => c.url.pathname.includes("searchAnalytics"));
    expect(urls).toHaveLength(7);
    expect(urls[0]!.url.pathname).toContain("/sites/sc-domain%3Aclinica.test/");
  });

  it("ler de novo não duplica, e quem não tem respostas por IA continua com o resto", async () => {
    const { owner, clientId, siteId } = await linked(site({ ai: "unsupported" }));
    await drain();
    await requestSeoSync(owner, siteId);
    await expect(requestSeoSync(owner, siteId)).rejects.toBeInstanceOf(RateLimitError);
    await drain();
    const d = (await getSeo(owner, clientId))!;
    expect(d).toMatchObject({ ai: null, now: { clicks: 280 }, totalQueries: 2 });
  });

  it("site sem números ainda não inventa período", async () => {
    const { owner, clientId } = await linked(site({ days: 0 }));
    await drain();
    expect(await getSeo(owner, clientId)).toMatchObject({
      window: null,
      site: { syncStatus: "ok" },
      weeks: [],
      queries: [],
    });
  });

  it("acesso removido no Google: a conexão pede novo login e a tela diz o motivo", async () => {
    let down = false;
    const { owner, clientId, siteId } = await linked(site(), {
      intercept: () => (down ? { status: 401, json: { error: { message: "Invalid Credentials" } } } : null),
    });
    await drain();
    down = true;
    await requestSeoSync(owner, siteId);
    await drain();
    expect(await seoConnectionState(owner)).toMatchObject({ connected: false, needsReconnect: true });
    const d = (await getSeo(owner, clientId))!;
    expect(d.site).toMatchObject({ syncStatus: "error", connected: false });
    expect(d.site.lastError).toContain("Conecte de novo");
    // Os números já lidos continuam.
    expect(d.now.clicks).toBe(280);
  });

  it("a leitura do dia entra na fila uma vez, só depois das 6h", async () => {
    const { owner, clientId, siteId } = await linked();
    await drain();
    const tomorrow = addDays(dateInTimeZone(new Date(), "America/Sao_Paulo"), 1);
    await enqueueDueSeoSyncs(new Date(`${tomorrow}T08:00:00Z`));
    const queued = () =>
      withTx(systemCtx("teste"), (tx) =>
        many(tx, "SELECT id FROM jobs WHERE client_id = $1 AND type = 'seo.sync' AND status = 'queued'", [clientId]),
      );
    expect(await queued()).toHaveLength(0);
    await enqueueDueSeoSyncs(new Date(`${tomorrow}T09:30:00Z`));
    await enqueueDueSeoSyncs(new Date(`${tomorrow}T10:30:00Z`));
    expect(await queued()).toHaveLength(1);
    await unlinkSite(owner, siteId);
    expect(await queued()).toHaveLength(0);
    expect(await getSeo(owner, clientId)).toBeNull();
  });

  it("isolamento: cada site é de um cliente, e quem não atende o cliente não vê", async () => {
    const { owner, clientId } = await linked();
    await drain();
    const other = await createClient(owner, { name: "Outra" });
    await expect(linkSite(owner, other.id, SITE)).rejects.toBeInstanceOf(ValidationError);
    await expect(linkSite(owner, clientId, "https://outro.test/")).rejects.toBeInstanceOf(ConflictError);
    const editor = await addMember(owner, "editor");
    await giveAccess(owner, editor, other.id);
    expect(await listSeo(editor)).toEqual([]);
    await expect(getSeo(editor, clientId)).rejects.toThrow("não encontrado");
    await expect(listSeoConnections(editor)).rejects.toBeInstanceOf(ForbiddenError);
    const stranger = (await newOrg()).owner;
    expect(await listSeo(stranger)).toEqual([]);
    expect(await listAvailableSites(stranger)).toEqual([]);
  });
});
