import { afterEach, describe, expect, it } from "vitest";
import { many, systemCtx, userCtx, withTx } from "../../src/server/db";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../../src/server/errors";
import { setSocialFetch } from "../../src/server/integrations/social/http";
import {
  checkAdAction,
  decideAdAction,
  listAdActions,
  pendingAdActions,
  requestAdAction,
} from "../../src/server/services/ads-actions";
import { linkAdAccount, listAdAccounts } from "../../src/server/services/ads-accounts";
import { connectSystemUser, startAdsLogin } from "../../src/server/services/ads-connections";
import { createClient } from "../../src/server/services/clients";
import { listInbox } from "../../src/server/services/inbox";
import { saveAppCredentials } from "../../src/server/services/integration-apps";
import { updateMember } from "../../src/server/services/users";
import { impactOf } from "../../src/lib/ads/impact";
import { addDays, dateInTimeZone } from "../../src/lib/ads/dates";
import { addMember, newOrg } from "./helpers";
import { bodyOf, fakeFetch, type FakeReply } from "../support/fake-fetch";
import { metaAdsLoginRoutes } from "../support/fake-meta-ads";

afterEach(() => setSocialFetch(undefined));

const TOKEN = "EAAtokendosistema012345678901234567890123456789";
let seq = 7000;
const sys = <T extends object>(sql: string, args: unknown[] = []) =>
  withTx(systemCtx("teste"), (tx) => many<T>(tx, sql, args));

/** Campanha 501 na Meta: guarda o estado e as mudanças recebidas. */
function fakeCampaign(
  account: string,
  o: { onPost?: () => FakeReply | null; afterPost?: () => FakeReply | null } = {},
) {
  const meta = { status: "ACTIVE", daily_budget: "5000", account_id: account };
  const posts: Array<Record<string, string>> = [];
  setSocialFetch(
    fakeFetch([
      {
        method: "POST",
        match: /\/501$/,
        reply: (_url: URL, init: RequestInit) => {
          const { appsecret_proof: _proof, ...change } = bodyOf(init);
          posts.push(change as Record<string, string>);
          const forced = o.onPost?.();
          if (forced) return forced;
          Object.assign(meta, change);
          return { json: { success: true } };
        },
      },
      {
        match: /\/501\?/,
        reply: () =>
          (posts.length ? o.afterPost?.() : null) ?? { json: { id: "501", effective_status: meta.status, ...meta } },
      },
    ]).fn,
  );
  return { meta, posts };
}

async function setup(scopes = ["ads_read", "business_management", "ads_management"]) {
  const { owner } = await newOrg();
  const { id: clientId } = await createClient(owner, { name: "Clínica Teste" });
  const account = String(++seq);
  await saveAppCredentials(owner, "meta", { publicId: "1234567890", secret: "segredo-do-app-meta" });
  setSocialFetch(fakeFetch(metaAdsLoginRoutes([{ id: account, name: "Conta" }], { scopes })).fn);
  await connectSystemUser(owner, TOKEN);
  const { accountId } = await linkAdAccount(owner, clientId, account);
  const [entity] = await sys<{ id: string }>(
    `INSERT INTO ad_entities (organization_id, client_id, ad_account_id, level, external_id, name, status, effective_status, daily_budget, result_type)
     VALUES ($1, $2, $3, 'campaign', '501', 'Consultas', 'ACTIVE', 'ACTIVE', 50, 'lead') RETURNING id`,
    [owner.organizationId, clientId, accountId],
  );
  return { owner, clientId, account, accountId, entityId: entity!.id };
}

const statusOf = async (id: string) =>
  (await sys<{ status: string; error: string | null }>("SELECT status, error FROM ad_actions WHERE id = $1", [id]))[0]!;

describe("mudanças na Meta com aprovação", () => {
  it("Criação pede, nada muda até a administração aprovar; depois a Meta é alterada e conferida", async () => {
    const s = await setup();
    const editor = await addMember(s.owner, "editor");
    await updateMember(s.owner, editor.userId, { role: "editor", isActive: true, clientIds: [s.clientId] });
    const { meta, posts } = fakeCampaign(s.account);
    await sys(
      `INSERT INTO ad_diagnoses (organization_id, client_id, entity_id, date, verdict, basis, summary, action, recommendation)
       VALUES ($1, $2, $3, current_date - 1, 'ruim', 'none', 'Cara', 'reduzir_verba', 'Reduza')`,
      [s.owner.organizationId, s.clientId, s.entityId],
    );

    const req = { entityId: s.entityId, kind: "budget" as const, dailyBudget: "40,00", reason: "Custo acima da meta" };
    await expect(requestAdAction(editor, req, { apply: true })).rejects.toBeInstanceOf(ForbiddenError);
    const { id } = await requestAdAction(editor, req);
    expect(posts).toEqual([]);
    expect((await listInbox(s.owner)).items[0]).toMatchObject({ kind: "ads.change_requested", href: "/campanhas" });
    expect(await pendingAdActions(s.owner)).toBe(1);
    expect(await pendingAdActions(editor)).toBe(0);
    await expect(requestAdAction(editor, { entityId: s.entityId, kind: "pause" })).rejects.toBeInstanceOf(
      ConflictError,
    );
    await expect(decideAdAction(editor, id, "approve")).rejects.toBeInstanceOf(ForbiddenError);
    // Nem uma escrita direta no banco aprova por fora.
    await withTx(userCtx(editor.userId), (tx) => tx.query("UPDATE ad_actions SET status = 'done', decided_at = now()"));
    expect((await statusOf(id)).status).toBe("pending");

    // Dois cliques ao mesmo tempo aplicam uma vez só.
    const both = await Promise.allSettled([
      decideAdAction(s.owner, id, "approve"),
      decideAdAction(s.owner, id, "approve"),
    ]);
    expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(posts).toEqual([{ daily_budget: "4000" }]);
    expect(meta.daily_budget).toBe("4000");
    const [action] = await listAdActions(s.owner, { campaignId: s.entityId });
    expect(action).toMatchObject({ status: "done", campaignId: s.entityId, impact: { after: null } });
    expect(action!.summary).toMatch(/Reduzir a verba diária de R\$\s50,00 para R\$\s40,00/);
    expect((await listInbox(editor)).items[0]).toMatchObject({ kind: "ads.change_decided" });
    const [local] = await sys<{ b: number }>("SELECT daily_budget::float8 AS b FROM ad_entities WHERE id = $1", [
      s.entityId,
    ]);
    expect(local!.b).toBe(40);
    const [d] = await sys<{ status: string }>("SELECT status FROM ad_diagnoses WHERE entity_id = $1", [s.entityId]);
    expect(d!.status).toBe("done");
    // Uma segunda mudança de verba no mesmo dia furaria o limite de 20%.
    await expect(requestAdAction(s.owner, { entityId: s.entityId, kind: "budget", dailyBudget: "33" })).rejects.toThrow(
      /24 horas/,
    );
  });

  it("limita a verba a 20% do valor atual na Meta e recusa pedidos sem efeito", async () => {
    const s = await setup();
    fakeCampaign(s.account);
    const budget = (dailyBudget: string) =>
      requestAdAction(s.owner, { entityId: s.entityId, kind: "budget", dailyBudget });
    for (const v of ["39,99", "60,01", "500", "0", "", "abc", "50"])
      await expect(budget(v), v).rejects.toBeInstanceOf(ValidationError);
    await expect(requestAdAction(s.owner, { entityId: s.entityId, kind: "resume" })).rejects.toThrow(/Já está ligada/);
    expect(await sys("SELECT id FROM ad_actions WHERE client_id = $1", [s.clientId])).toEqual([]);
  });

  it("não aplica se a campanha mudou na Meta depois do pedido, nem se a conta não confere", async () => {
    const s = await setup();
    const { meta, posts } = fakeCampaign(s.account);
    const { id } = await requestAdAction(s.owner, { entityId: s.entityId, kind: "budget", dailyBudget: 55 });
    meta.daily_budget = "20000";
    await expect(decideAdAction(s.owner, id, "approve")).rejects.toThrow(/mudou na Meta depois do pedido/);
    expect(await statusOf(id)).toMatchObject({ status: "failed" });
    meta.account_id = "999";
    await expect(requestAdAction(s.owner, { entityId: s.entityId, kind: "pause" })).rejects.toThrow(
      /não é mais da conta/,
    );
    expect(posts).toEqual([]);
  });

  it("recusa explícita falha; sem resposta clara fica a conferir, e conferir nunca envia de novo", async () => {
    const s = await setup();
    fakeCampaign(s.account, {
      onPost: () => ({ status: 400, json: { error: { code: 100, message: "Invalid parameter" } } }),
    });
    await expect(requestAdAction(s.owner, { entityId: s.entityId, kind: "pause" }, { apply: true })).rejects.toThrow(
      /Invalid parameter/,
    );
    expect(await sys("SELECT status FROM ad_actions WHERE client_id = $1", [s.clientId])).toEqual([
      { status: "failed" },
    ]);

    // A Meta aceitou, mas a leitura seguinte foi recusada: não dá para dizer que falhou.
    const state = { broken: true };
    const { posts } = fakeCampaign(s.account, {
      afterPost: () => (state.broken ? { status: 400, json: { error: { code: 100, message: "Ops" } } } : null),
    });
    await expect(requestAdAction(s.owner, { entityId: s.entityId, kind: "pause" }, { apply: true })).rejects.toThrow(
      /Conferir na Meta/,
    );
    const [open] = await listAdActions(s.owner, { open: true });
    expect(open).toMatchObject({ status: "unknown", canCheck: true });
    state.broken = false;
    await checkAdAction(s.owner, open!.id);
    expect((await statusOf(open!.id)).status).toBe("done");
    expect(posts).toEqual([{ status: "PAUSED" }]);
  });

  it("recusar não altera nada; conexão só de leitura e outra organização não mudam campanhas", async () => {
    const s = await setup();
    const { posts } = fakeCampaign(s.account);
    const { id } = await requestAdAction(s.owner, { entityId: s.entityId, kind: "pause" });
    await decideAdAction(s.owner, id, "reject");
    await expect(decideAdAction(s.owner, id, "approve")).rejects.toBeInstanceOf(ConflictError);
    expect(posts).toEqual([]);

    const { owner: other } = await newOrg("Outra");
    await expect(requestAdAction(other, { entityId: s.entityId, kind: "pause" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(decideAdAction(other, id, "approve")).rejects.toBeInstanceOf(NotFoundError);
    expect(await listAdActions(other, { campaignId: s.entityId })).toEqual([]);

    const ro = await setup(["ads_read", "business_management"]);
    expect((await listAdAccounts(ro.owner))[0]).toMatchObject({ connected: true, canChange: false });
    fakeCampaign(ro.account);
    await expect(requestAdAction(ro.owner, { entityId: ro.entityId, kind: "pause" })).rejects.toThrow(/só de leitura/);
    // A permissão de mudança só é pedida quando a administração escolhe.
    expect(await startAdsLogin(ro.owner)).not.toContain("ads_management");
    expect(await startAdsLogin(ro.owner, { write: true })).toContain("ads_management");
  });

  it("compara 7 dias antes com os dias completos depois, sem o dia da mudança", () => {
    const today = dateInTimeZone(new Date(), "America/Sao_Paulo");
    const changed = addDays(today, -3);
    const day = (n: number, spend: number, results: number) => ({
      date: addDays(changed, n),
      spend,
      results,
      impressions: 0,
      reach: 0,
      clicks: 0,
      linkClicks: 0,
      landingPageViews: 0,
      conversionValue: 0,
      video3s: 0,
      thruplays: 0,
    });
    const days = [
      ...Array.from({ length: 7 }, (_, i) => day(i - 7, 70, 7)),
      day(0, 999, 1),
      day(1, 40, 5),
      day(2, 40, 5),
    ];
    const r = impactOf(days, changed, today);
    expect(r.before).toMatchObject({ spendPerDay: 70, resultsPerDay: 7, costPerResult: 10 });
    expect(r.after).toMatchObject({ spendPerDay: 40, resultsPerDay: 5, costPerResult: 8, window: { days: 2 } });
    expect(impactOf(days, addDays(today, -1), today).after).toBeNull();
  });
});
