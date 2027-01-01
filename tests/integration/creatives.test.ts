import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { many, one, systemCtx, withTx } from "../../src/server/db";
import { setAiFetchOverride, setProviderOverride } from "../../src/server/ai/gateway";
import type { AuthContext } from "../../src/server/auth/types";
import { ConflictError, ForbiddenError, NotFoundError, ProviderNotConfiguredError } from "../../src/server/errors";
import { processNextJob } from "../../src/server/jobs/worker";
import { createClient } from "../../src/server/services/clients";
import {
  createCreatives,
  decideCreative,
  getCreative,
  listCreatives,
  requestCreativeMedia,
  updateCreative,
  attachCreativeImage,
  detachCreativeImage,
  writeCreative,
} from "../../src/server/services/creatives";
import { getMediaFile, listMedia, uploadMedia } from "../../src/server/services/media";
import { updateMember } from "../../src/server/services/users";
import { fakeFetch, type FakeReply } from "../support/fake-fetch";
import { KEYS, restoreAi, simulateAiNetwork } from "./ai-network";
import { FakeProvider, addMember, newOrg, samplePng } from "./helpers";

const drain = async () => {
  while (await processNextJob("teste-criativos")) {
    /* esvazia a fila */
  }
};
const sys = <T extends object>(sql: string, args: unknown[] = []) =>
  withTx(systemCtx("teste"), (tx) => many<T>(tx, sql, args));

let provider: FakeProvider;
beforeEach(() => {
  simulateAiNetwork({ GEMINI_API_KEY: KEYS.gemini });
  provider = new FakeProvider();
  setProviderOverride(provider);
});
afterEach(() => {
  setProviderOverride(undefined);
  restoreAi();
});

/** Rede do Gemini para imagens; cada chamada consome a próxima resposta. */
function images(...replies: FakeReply[]) {
  const ok = (): FakeReply => ({
    json: {
      status: "completed",
      steps: [
        {
          type: "model_output",
          content: [{ type: "image", data: samplePng(108, 192, randomColor()).toString("base64") }],
        },
      ],
      usage: { total_input_tokens: 1000, total_output_tokens: 2000, total_thought_tokens: 0 },
    },
  });
  const net = fakeFetch([{ method: "POST", match: /interactions$/, reply: () => replies.shift() ?? ok() }]);
  setAiFetchOverride(net.fn);
  return net;
}
let color = 0x100000;
const randomColor = () => `#${(color += 0x010203).toString(16)}`;

async function setup() {
  const { owner } = await newOrg();
  const { id: clientId } = await createClient(owner, { name: "Clínica Teste" });
  const { ids } = await createCreatives(owner, { clientId, request: "Consulta de avaliação para adultos", count: 2 });
  return { owner, clientId, id: ids[0]!, ids };
}
const runOf = (id: string) =>
  withTx(systemCtx("teste"), (tx) =>
    one<{ status: string; cost: number; skill_id: string }>(
      tx,
      `SELECT r.status, r.cost_usd::float AS cost, r.skill_id FROM creative_media m JOIN ai_runs r ON r.id = m.ai_run_id WHERE m.id = $1`,
      [id],
    ),
  );

describe("criativos de anúncio", () => {
  it("escreve as variações juntas, marca números que ninguém informou e não repete abordagens", async () => {
    const { owner, clientId, ids } = await setup();
    const k = await getCreative(owner, ids[0]!);
    expect(k).toMatchObject({ status: "draft", clientName: "Clínica Teste", campaignId: null, isDemo: false });
    expect(k.siblings.map((s) => s.id)).toEqual([ids[1]]);
    expect(provider.requests[0]!.task).toContain("Consulta de avaliação para adultos");
    await createCreatives(owner, { clientId, request: "Outro pedido", count: 1 });
    expect(provider.requests[1]!.task).toContain(k.angle);
    expect((await listCreatives(owner, { clientId })).total).toBe(3);
    await expect(createCreatives(owner, { clientId, count: 1 })).rejects.toThrow(/Diga o que/);

    // Número inventado pela IA fica marcado; ao sair do texto, a marca some.
    await sys("UPDATE ad_creatives SET headline = 'Só R$ 99,90', to_check = ARRAY['R$ 99,90'] WHERE id = $1", [k.id]);
    const text = { primaryText: "Agende", description: "", visual: "Recepção clara", motion: "" };
    await updateCreative(owner, k.id, { ...text, headline: "Por R$ 99,90" });
    expect((await getCreative(owner, k.id)).toCheck).toEqual(["R$ 99,90"]);
    await updateCreative(owner, k.id, { ...text, headline: "Agende hoje" });
    expect((await getCreative(owner, k.id)).toCheck).toEqual([]);
  });

  it("gera a imagem na fila, guarda na biblioteca do cliente e registra o custo", async () => {
    const { owner, clientId, id } = await setup();
    const net = images();
    const photo = await uploadMedia(owner, clientId, { filename: "produto.png", data: samplePng(300, 300) }, {});
    const m = await requestCreativeMedia(owner, id, { kind: "image", ratio: "9:16", referenceIds: [photo.id] });
    expect((await getCreative(owner, id)).media[0]).toMatchObject({ status: "pending", ratio: "9:16" });
    await drain();
    const [media] = (await getCreative(owner, id)).media;
    expect(media).toMatchObject({ status: "done", error: null, costUsd: 0.0615 });
    // 1.000 de entrada a US$ 1,50 e 2.000 de saída a US$ 30, por milhão.
    expect(await runOf(m.id)).toEqual({ status: "succeeded", cost: 0.0615, skill_id: "creative.image" });
    expect((await getMediaFile(owner, media!.assetId!)).mimeType).toBe("image/png");
    const saved = (await listMedia(owner, { clientId })).items.find((x) => x.id === media!.assetId);
    expect(saved?.licenseNote).toContain("gerada por IA");
    expect(String(net.calls[0]!.init.body)).toContain("anexadas mostram o produto");
    expect((await listCreatives(owner, { clientId })).items.find((k) => k.id === id)?.coverId).toBe(media!.assetId);
  });

  it("falha passageira volta para a fila sem duplicar; recusa encerra e aparece no criativo", async () => {
    const { owner, id } = await setup();
    const net = images(
      { status: 503, json: [{ error: { message: "fora" } }] },
      { json: { status: "completed", steps: [], usage: { total_input_tokens: 1000 } } },
    );
    await requestCreativeMedia(owner, id, { kind: "image", ratio: "4:5" });
    await drain();
    expect((await getCreative(owner, id)).media[0]!.status).toBe("pending");
    await sys("UPDATE jobs SET run_after = now() WHERE status = 'queued' AND organization_id = $1", [
      owner.organizationId,
    ]);
    await drain();
    expect((await getCreative(owner, id)).media[0]).toMatchObject({
      status: "failed",
      error: expect.stringContaining("política"),
      costUsd: 0.0015,
    });
    expect(net.calls).toHaveLength(2);
  });

  it("geração interrompida no meio não é repetida sozinha, para não cobrar duas vezes", async () => {
    const { owner, id } = await setup();
    const net = images();
    const m = await requestCreativeMedia(owner, id, { kind: "image", ratio: "1:1" });
    await sys("UPDATE creative_media SET status = 'running' WHERE id = $1", [m.id]);
    await drain();
    expect(net.calls).toHaveLength(0);
    expect((await getCreative(owner, id)).media[0]).toMatchObject({
      status: "failed",
      error: expect.stringContaining("interrompida"),
    });
  });

  it("vídeo parte de uma imagem vertical pronta; imagem precisa de uma IA que faça imagem", async () => {
    const { owner, id } = await setup();
    images();
    const square = await requestCreativeMedia(owner, id, { kind: "image", ratio: "1:1" });
    const tall = await requestCreativeMedia(owner, id, { kind: "image", ratio: "9:16" });
    const video = (sourceId: string) => requestCreativeMedia(owner, id, { kind: "video", sourceId, seconds: 8 });
    await expect(video(tall.id)).rejects.toThrow(/imagem pronta/);
    await drain();
    await expect(video(square.id)).rejects.toThrow(/vertical/);
    const v = await video(tall.id);
    expect((await getCreative(owner, id)).media.find((x) => x.id === v.id)).toMatchObject({
      kind: "video",
      seconds: 8,
    });

    simulateAiNetwork({ ANTHROPIC_API_KEY: KEYS.anthropic });
    setProviderOverride(provider);
    await expect(requestCreativeMedia(owner, id, { kind: "image", ratio: "1:1" })).rejects.toBeInstanceOf(
      ProviderNotConfiguredError,
    );
    await expect(video(tall.id)).rejects.toBeInstanceOf(ProviderNotConfiguredError);
  });

  it("aprovar é de quem aprova; decidido, o criativo fecha até alguém reabrir", async () => {
    const { owner, clientId, id } = await setup();
    const member = async (role: "editor" | "reviewer" | "viewer"): Promise<AuthContext> => {
      const auth = await addMember(owner, role);
      await updateMember(owner, auth.userId, { role, isActive: true, clientIds: [clientId] });
      return auth;
    };
    const [editor, reviewer, viewer] = [await member("editor"), await member("reviewer"), await member("viewer")];
    await expect(decideCreative(editor, id, "approved")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(decideCreative(viewer, id, "discarded")).rejects.toBeInstanceOf(ForbiddenError);
    await decideCreative(reviewer, id, "approved");
    expect(await getCreative(viewer, id)).toMatchObject({ status: "approved", decidedByName: "Pessoa reviewer" });
    await expect(requestCreativeMedia(editor, id, { kind: "image", ratio: "1:1" })).rejects.toBeInstanceOf(
      ConflictError,
    );
    await expect(decideCreative(reviewer, id, "discarded")).rejects.toBeInstanceOf(ConflictError);
    await expect(decideCreative(editor, id, "draft")).rejects.toBeInstanceOf(ForbiddenError);
    await decideCreative(reviewer, id, "draft");
    await decideCreative(editor, id, "discarded");
    expect((await listCreatives(owner, { clientId })).total).toBe(1);
    expect((await listCreatives(owner, { clientId, status: "discarded" })).total).toBe(1);
  });

  it("outra agência e quem não atende o cliente não enxergam", async () => {
    const { owner, id } = await setup();
    const { owner: other } = await newOrg("Outra");
    const outsider = await addMember(owner, "editor");
    for (const auth of [other, outsider]) {
      await expect(getCreative(auth, id)).rejects.toBeInstanceOf(NotFoundError);
      await expect(decideCreative(auth, id, "discarded")).rejects.toBeInstanceOf(NotFoundError);
      expect((await listCreatives(auth)).total).toBe(0);
    }
  });
});

describe("criativo escrito à mão", () => {
  it("não usa IA, aceita imagem da biblioteca e segue para a aprovação", async () => {
    const { owner } = await newOrg();
    const { id: clientId } = await createClient(owner, { name: "Padaria" });
    const { id: otherClient } = await createClient(owner, { name: "Outro" });
    const draft = { clientId, angle: "Pão quente", headline: "Sai às 7h", primaryText: "Venha cedo.", visual: "Pães" };
    await expect(writeCreative(owner, { ...draft, headline: " " })).rejects.toThrow(/Título/);
    const { id } = await writeCreative(owner, draft);
    expect(await getCreative(owner, id)).toMatchObject({ angle: "Pão quente", toCheck: [], isDemo: false, media: [] });

    const upload = (client: string, w: number, h: number) =>
      uploadMedia(owner, client, { filename: "foto.png", data: samplePng(w, h, randomColor()) }, { kind: "image" });
    const photo = await upload(clientId, 90, 160);
    await attachCreativeImage(owner, id, photo.id);
    await expect(attachCreativeImage(owner, id, photo.id)).rejects.toBeInstanceOf(ConflictError);
    await expect(attachCreativeImage(owner, id, (await upload(otherClient, 50, 50)).id)).rejects.toThrow(/disponível/);
    const k = await getCreative(owner, id);
    expect(k).toMatchObject({ coverId: photo.id, media: [{ ratio: "9:16", status: "done", model: "biblioteca" }] });
    // Escolheu a errada: sai do criativo, continua na biblioteca, e pode voltar.
    await detachCreativeImage(owner, id, k.media[0]!.id);
    expect((await getCreative(owner, id)).media).toEqual([]);
    await expect(detachCreativeImage(owner, id, k.media[0]!.id)).rejects.toBeInstanceOf(ConflictError);
    await attachCreativeImage(owner, id, photo.id);
    await decideCreative(owner, id, "approved");
    await expect(detachCreativeImage(owner, id, (await getCreative(owner, id)).media[0]!.id)).rejects.toThrow(
      /decidido/,
    );
    await expect(attachCreativeImage(owner, id, (await upload(clientId, 60, 60)).id)).rejects.toThrow(/decidido/);
    expect(await sys("SELECT 1 FROM ai_runs WHERE client_id = $1", [clientId])).toEqual([]);
  });
});
