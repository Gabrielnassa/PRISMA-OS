import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { many, systemCtx, userCtx, withTx } from "../../src/server/db";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../../src/server/errors";
import { setSocialFetch } from "../../src/server/integrations/social/http";
import { processNextJob } from "../../src/server/jobs/worker";
import { linkAdAccount } from "../../src/server/services/ads-accounts";
import { pendingAdActions } from "../../src/server/services/ads-actions";
import { connectSystemUser } from "../../src/server/services/ads-connections";
import {
  decideAdLaunch,
  launchOptions,
  listAdLaunches,
  requestAdLaunch,
  setVideoStep,
} from "../../src/server/services/ads-launches";
import { setPeopleShown } from "../../src/server/services/appearances";
import { createClient } from "../../src/server/services/clients";
import { listInbox } from "../../src/server/services/inbox";
import { saveAppCredentials } from "../../src/server/services/integration-apps";
import { deleteMedia, uploadMedia } from "../../src/server/services/media";
import { createPartner } from "../../src/server/services/partners";
import type { AuthContext } from "../../src/server/auth/types";
import { bodyOf, fakeFetch, type FakeReply } from "../support/fake-fetch";
import { metaAdsLoginRoutes } from "../support/fake-meta-ads";
import { addMember, giveAccess, newOrg, samplePng } from "./helpers";

beforeEach(() => setVideoStep(5));
afterEach(() => {
  setSocialFetch(undefined);
  setVideoStep(undefined);
});

let seq = 8000;
const sys = <T extends object>(sql: string, args: unknown[] = []) =>
  withTx(systemCtx("teste"), (tx) => many<T>(tx, sql, args));

async function drain() {
  for (let i = 0; i < 10; i++) {
    await sys("UPDATE jobs SET run_after = now() WHERE type = 'ads.launch' AND status = 'queued'");
    if (!(await processNextJob("teste-anuncios"))) return;
  }
}

const SITE = {
  page_id: "10",
  link_data: {
    link: "https://clinica.example/",
    call_to_action: { type: "LEARN_MORE", value: { link: "https://clinica.example/" } },
  },
};

/** A conta de anúncios na Meta: guarda o que foi criado e pode falhar em uma etapa. */
function fakeMeta(account: string, o: { spec?: unknown; fail?: (step: string, n: number) => FakeReply | null } = {}) {
  const ads: Array<Record<string, string>> = [];
  const creatives: Array<Record<string, string>> = [];
  const sent: string[] = [];
  const step = (name: string, fn: (init: RequestInit) => FakeReply) => {
    let n = 0;
    return (_u: URL, init: RequestInit) => {
      sent.push(name);
      return o.fail?.(name, ++n) ?? fn(init);
    };
  };
  const net = fakeFetch([
    {
      match: /\/901\?/,
      reply: () => ({
        json: {
          account_id: account,
          adset_id: "701",
          creative: { object_story_spec: o.spec === undefined ? SITE : o.spec, url_tags: "utm_source=meta" },
        },
      }),
    },
    {
      method: "POST",
      match: /\/adimages$/,
      reply: step("imagem", (i) => ({
        json: { images: { bytes: { hash: `hash${Buffer.from(bodyOf(i).bytes!, "base64").length}` } } },
      })),
    },
    { method: "POST", match: /\/advideos$/, reply: step("video", () => ({ json: { id: "555" } })) },
    {
      match: /\/555\?/,
      reply: (_u, _i, n) => ({
        json:
          n < 3
            ? { status: { video_status: "processing" } }
            : { status: { video_status: "ready" }, picture: "https://scontent.fbcdn.net/capa.jpg" },
      }),
    },
    { match: /scontent\.fbcdn\.net/, reply: () => ({ text: "capa" }) },
    {
      method: "POST",
      match: /\/adcreatives$/,
      reply: step("conteudo", (i) => {
        creatives.push(bodyOf(i));
        return { json: { id: "c1" } };
      }),
    },
    {
      match: /\/701\/ads\?/,
      reply: () => ({
        json: {
          data: ads.map((a, i) => ({
            id: `ad${i + 1}`,
            creative: JSON.parse(a.creative!).creative_id ? { id: JSON.parse(a.creative!).creative_id } : {},
          })),
        },
      }),
    },
    {
      method: "POST",
      match: /\/ads$/,
      reply: (_u, i) => {
        sent.push("anuncio");
        ads.push(bodyOf(i));
        return o.fail?.("anuncio", ads.length) ?? { json: { id: `ad${ads.length}` } };
      },
    },
  ]);
  setSocialFetch(net.fn);
  return { ads, creatives, sent, calls: net.calls };
}

async function setup(o: { video?: boolean } = {}) {
  const { owner } = await newOrg();
  const { id: clientId } = await createClient(owner, { name: "Clínica Teste" });
  const account = String(++seq);
  await saveAppCredentials(owner, "meta", { publicId: "1234567890", secret: "segredo-do-app-meta" });
  setSocialFetch(
    fakeFetch(
      metaAdsLoginRoutes([{ id: account, name: "Conta" }], {
        scopes: ["ads_read", "business_management", "ads_management"],
      }),
    ).fn,
  );
  await connectSystemUser(owner, "EAAtokendosistema012345678901234567890123456789");
  const { accountId } = await linkAdAccount(owner, clientId, account);
  let parent: string | null = null;
  const ids: string[] = [];
  for (const [level, ext, name] of [
    ["campaign", "501", "Consultas"],
    ["adset", "701", "Mulheres 30+"],
    ["ad", "901", "Anúncio atual"],
  ]) {
    const [e]: Array<{ id: string }> = await sys<{ id: string }>(
      `INSERT INTO ad_entities (organization_id, client_id, ad_account_id, level, external_id, parent_id, name, status, effective_status, result_type)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'ACTIVE', 'ACTIVE', 'lead') RETURNING id`,
      [owner.organizationId, clientId, accountId, level, ext, parent, name],
    );
    parent = e!.id;
    ids.push(e!.id);
  }
  const [creative] = await sys<{ id: string }>(
    `INSERT INTO ad_creatives (organization_id, client_id, batch_id, angle, headline, primary_text, visual, status, decided_at)
     VALUES ($1, $2, gen_random_uuid(), 'Sem espera', 'Consulta sem fila', 'Agende hoje e seja atendido.', 'Recepção', 'approved', now()) RETURNING id`,
    [owner.organizationId, clientId],
  );
  const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom0000isommp42"), Buffer.alloc(100)]);
  const { id: assetId } = await uploadMedia(
    owner,
    clientId,
    o.video ? { filename: "video.mp4", data: mp4 } : { filename: "foto.png", data: samplePng(200, 200) },
    {},
  );
  const ask = (auth: AuthContext, over: object = {}, apply = false) =>
    requestAdLaunch(
      auth,
      { creativeId: creative!.id, modelId: ids[2]!, assetId, name: "Sem espera v1", ...over },
      { apply },
    );
  return { owner, clientId, account, creativeId: creative!.id, campaignId: ids[0]!, adsetId: ids[1]!, assetId, ask };
}

describe("subir anúncio na Meta", () => {
  it("pedido, aprovação e criação: pausado, no conjunto do modelo, e já aparece em Campanhas", async () => {
    const s = await setup();
    const editor = await addMember(s.owner, "editor");
    await giveAccess(s.owner, editor, s.clientId);
    const meta = fakeMeta(s.account);
    expect(await launchOptions(editor, s.creativeId)).toMatchObject({
      models: [{ name: "Anúncio atual", adset: "Mulheres 30+", campaign: "Consultas", active: true }],
      files: [{ id: s.assetId, kind: "image", fromCreative: false }],
    });
    const { id } = await s.ask(editor);
    // Nada foi enviado à Meta com o pedido.
    expect(meta.calls.every((c) => c.method === "GET")).toBe(true);
    expect(await pendingAdActions(s.owner)).toBe(1);
    expect((await listInbox(s.owner)).items[0]!.title).toContain("Sem espera v1");
    await expect(decideAdLaunch(editor, id, "approve")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(s.ask(editor, {}, true)).rejects.toBeInstanceOf(ForbiddenError);

    await decideAdLaunch(s.owner, id, "approve");
    await expect(decideAdLaunch(s.owner, id, "approve")).rejects.toBeInstanceOf(ConflictError);
    await drain();
    expect(meta.ads).toHaveLength(1);
    expect(meta.ads[0]).toMatchObject({ status: "PAUSED", adset_id: "701", name: "Sem espera v1" });
    expect(JSON.parse(meta.creatives[0]!.object_story_spec!)).toMatchObject({
      page_id: "10",
      link_data: {
        name: "Consulta sem fila",
        message: "Agende hoje e seja atendido.",
        link: "https://clinica.example/",
      },
    });
    expect(meta.creatives[0]!.url_tags).toBe("utm_source=meta");
    const [done] = await listAdLaunches(s.owner, { creativeId: s.creativeId });
    expect(done).toMatchObject({ status: "done", metaUrl: expect.stringContaining("selected_ad_ids=ad1") as string });
    const [entity] = await sys<{ status: string; parent_id: string }>(
      "SELECT status, parent_id FROM ad_entities WHERE client_id = $1 AND external_id = 'ad1'",
      [s.clientId],
    );
    expect(entity).toEqual({ status: "PAUSED", parent_id: s.adsetId });
    expect((await listInbox(editor)).items[0]!.body).toContain("pausado");
  });

  it("vídeo: espera a Meta processar e usa a capa dela", async () => {
    const s = await setup({ video: true });
    const meta = fakeMeta(s.account);
    await s.ask(s.owner, {}, true);
    await drain();
    expect(meta.sent).toEqual(["video", "imagem", "conteudo", "anuncio"]);
    expect(JSON.parse(meta.creatives[0]!.object_story_spec!)).toMatchObject({
      video_data: { video_id: "555", image_hash: "hash4", title: "Consulta sem fila" },
    });
    expect((await listAdLaunches(s.owner, { creativeId: s.creativeId }))[0]!.status).toBe("done");
  });

  it("a resposta da criação se perdeu: a nova tentativa acha o anúncio e não cria outro", async () => {
    const s = await setup();
    const meta = fakeMeta(s.account, {
      fail: (step, n) => (step === "anuncio" && n === 1 ? { status: 500, json: { error: { code: 1 } } } : null),
    });
    await s.ask(s.owner, {}, true);
    await drain();
    expect(meta.ads).toHaveLength(1);
    expect(meta.sent).toEqual(["imagem", "conteudo", "anuncio"]);
    expect((await listAdLaunches(s.owner, { creativeId: s.creativeId }))[0]).toMatchObject({ status: "done" });
  });

  it("recusa da Meta aparece com o motivo, e tentar de novo continua de onde parou", async () => {
    const s = await setup();
    let blocked = true;
    const meta = fakeMeta(s.account, {
      fail: (step) =>
        step === "conteudo" && blocked
          ? { status: 400, json: { error: { code: 100, error_user_msg: "Texto não permitido" } } }
          : null,
    });
    const { id } = await s.ask(s.owner, {}, true);
    await drain();
    const [failed] = await listAdLaunches(s.owner, { creativeId: s.creativeId });
    expect(failed).toMatchObject({ status: "failed", error: expect.stringContaining("Texto não permitido") as string });
    blocked = false;
    await decideAdLaunch(s.owner, id, "retry");
    await drain();
    expect(meta.sent.filter((x) => x === "imagem")).toHaveLength(1);
    expect(meta.ads).toHaveLength(1);
  });

  it("autorização de uso para anúncio: pede confirmação e confere de novo na aprovação", async () => {
    const s = await setup();
    fakeMeta(s.account);
    const { id: pending } = await s.ask(s.owner);
    const { id: partnerId } = await createPartner(s.owner, s.clientId, { kind: "ugc", name: "Marina Souza" });
    await setPeopleShown(s.owner, { mediaAssetId: s.assetId }, [partnerId]);
    await expect(decideAdLaunch(s.owner, pending, "approve")).rejects.toThrow(/Marina Souza/);
    await decideAdLaunch(s.owner, pending, "reject");
    await expect(s.ask(s.owner)).rejects.toMatchObject({
      fieldErrors: { rights: expect.stringContaining("Marina Souza") as string },
    });
    const { id } = await s.ask(s.owner, { rightsConfirmed: true });
    await decideAdLaunch(s.owner, id, "approve");
    expect((await listAdLaunches(s.owner, { creativeId: s.creativeId }))[0]!.rightsNote).toContain("Marina");
  });

  it("modelo que não serve, criativo não aprovado, endereço e arquivo inválidos", async () => {
    const s = await setup();
    fakeMeta(s.account, { spec: null });
    await expect(s.ask(s.owner)).rejects.toThrow(/não serve de modelo/);
    fakeMeta("999");
    await expect(s.ask(s.owner)).rejects.toBeInstanceOf(ConflictError);
    fakeMeta(s.account);
    await expect(s.ask(s.owner, { link: "javascript:alert(1)" })).rejects.toMatchObject({
      fieldErrors: { link: expect.any(String) as string },
    });
    await expect(s.ask(s.owner, { modelId: s.adsetId })).rejects.toBeInstanceOf(NotFoundError);
    const { id } = await s.ask(s.owner);
    await deleteMedia(s.owner, s.assetId);
    await expect(s.ask(s.owner)).rejects.toBeInstanceOf(ValidationError);
    await decideAdLaunch(s.owner, id, "approve");
    await drain();
    expect((await listAdLaunches(s.owner, { creativeId: s.creativeId }))[0]).toMatchObject({
      status: "failed",
      error: expect.stringContaining("removido") as string,
    });
    await sys("UPDATE ad_creatives SET status = 'draft', decided_at = NULL WHERE id = $1", [s.creativeId]);
    await expect(s.ask(s.owner)).rejects.toThrow(/Aprove o criativo/);
  });

  it("isolamento: outra agência não vê, e ninguém grava um pedido já aprovado", async () => {
    const s = await setup();
    fakeMeta(s.account);
    const { id } = await s.ask(s.owner);
    const other = (await newOrg("Outra")).owner;
    expect(await listAdLaunches(other, { creativeId: s.creativeId })).toEqual([]);
    await expect(decideAdLaunch(other, id, "approve")).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      withTx(userCtx(s.owner.userId), (tx) =>
        tx.query("UPDATE ad_launches SET status = 'running', decided_at = now() WHERE id = $1", [id]),
      ),
    ).resolves.toMatchObject({ rowCount: 0 });
  });
});
