import { afterEach, describe, expect, it } from "vitest";
import { seal } from "../../src/server/crypto/secrets";
import { many, systemCtx, userCtx, withTx } from "../../src/server/db";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../../src/server/errors";
import { setSocialFetch } from "../../src/server/integrations/social/http";
import { createClient } from "../../src/server/services/clients";
import {
  addCompetitorAd,
  closeCompetitorAd,
  createCompetitor,
  getCompetitor,
  listCompetitors,
  refreshCompetitor,
  syncCompetitor,
  syncDueCompetitors,
  updateCompetitor,
} from "../../src/server/services/competitors";
import type { AuthContext } from "../../src/server/auth/types";
import { fakeFetch, type FakeReply } from "../support/fake-fetch";
import { addMember, giveAccess, newOrg } from "./helpers";

afterEach(() => setSocialFetch(undefined));

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString().replace("Z", "+0000");
const sys = (sql: string, args: unknown[] = []) => withTx(systemCtx("teste"), (tx) => tx.query(sql, args));

async function setup(connected = true) {
  const { owner } = await newOrg();
  const { id: clientId } = await createClient(owner, { name: "Clínica Aurora" });
  if (connected)
    await sys(
      `INSERT INTO social_accounts (organization_id, client_id, network, external_id, username, access_sealed)
       VALUES ($1, $2, 'instagram', $3, 'aurora', $4)`,
      [
        owner.organizationId,
        clientId,
        `17${Date.now()}`,
        seal("token-da-conta", `acct:${owner.organizationId}:${clientId}:instagram`),
      ],
    );
  return { owner, clientId };
}

const post = (id: string, days: number, likes?: number, comments = 0) => ({
  id,
  timestamp: ago(days),
  media_type: "IMAGE",
  caption: `Legenda\n${id}`,
  permalink: `https://www.instagram.com/p/${id}/`,
  ...(likes === undefined ? {} : { like_count: likes }),
  comments_count: comments,
});
const profile = (followers: number, posts: unknown[]): FakeReply => ({
  json: { business_discovery: { followers_count: followers, media: { data: posts } } },
});
function meta(reply: () => FakeReply) {
  const f = fakeFetch([{ match: /graph\.facebook\.com/, reply }]);
  setSocialFetch(f.fn);
  return f.calls;
}

const add = (owner: AuthContext, clientId: string, over = {}) =>
  createCompetitor(owner, clientId, {
    name: "Clínica Rival",
    instagram: "https://instagram.com/Rival.Clinica/",
    ...over,
  });

describe("concorrentes", () => {
  it("lê o perfil com a conta do cliente e calcula ritmo e média", async () => {
    const { owner, clientId } = await setup();
    const calls = meta(() =>
      profile(5200, [post("a", 2, 100, 10), post("b", 9, 40, 10), post("c", 12), post("velho", 60, 900)]),
    );
    const { id } = await add(owner, clientId);
    expect(await syncDueCompetitors()).toMatchObject({ failed: 0 });
    expect(new Headers(calls[0]!.init.headers).get("authorization")).toBe("Bearer token-da-conta");
    expect(calls[0]!.url.searchParams.get("fields")).toContain("username(rival.clinica)");
    const c = await getCompetitor(owner, id);
    expect(c).toMatchObject({
      followers: 5200,
      followersChange: null,
      pace: { posts: 3, perWeek: 0.7, averageInteractions: 80 },
      syncError: null,
    });
    expect(c.topPosts.map((p) => p.externalId)).toEqual(["velho", "a", "b", "c"]);
    expect(c.topPosts[3]).toMatchObject({ likes: null, excerpt: "Legenda c" });
    // Lido hoje: a próxima tarefa não repete.
    const before = calls.length;
    await syncDueCompetitors();
    expect(calls.length).toBe(before);
    await expect(refreshCompetitor(owner, id)).rejects.toThrow("acabaram de ser lidos");
  });

  it("mostra quanto o perfil cresceu depois de uma semana de leituras", async () => {
    const { owner, clientId } = await setup();
    meta(() => profile(1300, []));
    const { id } = await add(owner, clientId);
    await sys(
      "INSERT INTO competitor_days (competitor_id, organization_id, client_id, day, followers) VALUES ($1, $2, $3, current_date - 20, 1000)",
      [id, owner.organizationId, clientId],
    );
    await syncCompetitor(id);
    expect((await getCompetitor(owner, id)).followersChange).toBe(300);
  });

  it("uma falha fica explicada, não apaga os números e não desconecta a conta do cliente", async () => {
    const { owner, clientId } = await setup();
    let reply = profile(800, [post("a", 1, 10)]);
    meta(() => reply);
    const { id } = await add(owner, clientId);
    await syncCompetitor(id);
    reply = { status: 400, json: { error: { code: 190, message: "Invalid token" } } };
    expect((await syncCompetitor(id)).error).toContain("Conecte de novo");
    expect(await getCompetitor(owner, id)).toMatchObject({
      followers: 800,
      pace: { posts: 1 },
      syncError: expect.stringContaining("Conecte de novo"),
    });
    const [account] = await withTx(systemCtx("teste"), (tx) =>
      many<{ status: string }>(tx, "SELECT status FROM social_accounts WHERE client_id = $1", [clientId]),
    );
    expect(account!.status).toBe("active");
    reply = { status: 400, json: { error: { code: 110, message: "not found" } } };
    await expect(refreshCompetitor(owner, id)).rejects.toThrow("comercial ou de criador");
  });

  it("sem conta conectada, diz o que falta e não mostra zeros", async () => {
    const { owner, clientId } = await setup(false);
    const { id } = await add(owner, clientId);
    await syncCompetitor(id);
    const c = await getCompetitor(owner, id);
    expect(c.syncError).toContain("aba Redes");
    expect(c.pace).toBeNull();
  });

  it("não repete o @ no mesmo cliente; trocar o @ descarta os números do perfil antigo", async () => {
    const { owner, clientId } = await setup();
    meta(() => profile(800, [post("a", 1, 10)]));
    const { id } = await add(owner, clientId);
    await syncCompetitor(id);
    await expect(add(owner, clientId, { name: "De novo", instagram: "@rival.clinica" })).rejects.toThrow(ConflictError);
    await expect(add(owner, clientId, { name: "Ruim", instagram: "nome com espaço" })).rejects.toThrow(ValidationError);
    await expect(add(owner, clientId, { instagram: "", website: "javascript:alert(1)" })).rejects.toThrow(
      ValidationError,
    );
    await updateCompetitor(owner, id, { name: "Clínica Rival", instagram: "@outro", website: "", notes: "" });
    expect(await getCompetitor(owner, id)).toMatchObject({ followers: null, pace: null, topPosts: [], syncedAt: null });
  });

  it("registra anúncios vistos e quando saíram do ar", async () => {
    const { owner, clientId } = await setup();
    const { id } = await add(owner, clientId);
    await expect(addCompetitorAd(owner, id, { offer: "Avaliação grátis", seenOn: "2099-01-01" })).rejects.toThrow(
      ValidationError,
    );
    await addCompetitorAd(owner, id, { offer: "Avaliação grátis", seenOn: "2026-12-01" });
    expect((await listCompetitors(owner, clientId)).items[0]).toMatchObject({ runningAds: 1 });
    const [ad] = (await getCompetitor(owner, id)).ads;
    await closeCompetitorAd(owner, ad!.id, "saiu");
    await expect(closeCompetitorAd(owner, ad!.id, "saiu")).rejects.toThrow(NotFoundError);
    const c = await getCompetitor(owner, id);
    expect(c.runningAds).toBe(0);
    expect(c.ads[0]!.goneOn).not.toBeNull();
    await closeCompetitorAd(owner, ad!.id, "remover");
    expect((await getCompetitor(owner, id)).ads).toHaveLength(0);
  });

  it("respeita papel, cliente atribuído e agência", async () => {
    const { owner, clientId } = await setup();
    const { id } = await add(owner, clientId);
    const editor = await addMember(owner, "editor");
    expect((await listCompetitors(editor)).items).toHaveLength(0);
    await expect(getCompetitor(editor, id)).rejects.toThrow(NotFoundError);
    const viewer = await addMember(owner, "viewer");
    await giveAccess(owner, viewer, clientId);
    expect((await listCompetitors(viewer)).items).toHaveLength(1);
    await expect(add(viewer, clientId, { instagram: "" })).rejects.toThrow(ForbiddenError);
    const { owner: stranger } = await newOrg("Outra");
    await expect(getCompetitor(stranger, id)).rejects.toThrow(NotFoundError);
    for (const table of ["competitors", "competitor_days", "competitor_posts", "competitor_ads"])
      expect(await withTx(userCtx(stranger.userId), (tx) => many(tx, `SELECT 1 FROM ${table}`))).toHaveLength(0);
  });
});
