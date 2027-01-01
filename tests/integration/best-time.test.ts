import { afterEach, describe, expect, it } from "vitest";
import { maybeOne, one, systemCtx, withTx } from "../../src/server/db";
import { seal } from "../../src/server/crypto/secrets";
import { ForbiddenError, NotFoundError } from "../../src/server/errors";
import { createClient } from "../../src/server/services/clients";
import {
  clientBestTimes,
  countUnscheduled,
  refreshPostHistory,
  scheduleApproved,
  schedulePlan,
  suggestTimes,
  syncDuePostHistory,
} from "../../src/server/services/best-time";
import { createContent, decideApproval, getContent, submitForApproval } from "../../src/server/services/content";
import { listPublications } from "../../src/server/services/publications";
import { setSocialFetch } from "../../src/server/integrations/social/http";
import { processNextJob } from "../../src/server/jobs/worker";
import type { AuthContext } from "../../src/server/auth/types";
import { addMember, newOrg } from "./helpers";
import { fakeFetch } from "../support/fake-fetch";

afterEach(() => setSocialFetch(undefined));

const DAY = 86_400_000;
let seq = 0;

async function account(owner: AuthContext, clientId: string, network: "instagram" | "facebook") {
  const externalId = `17${Date.now()}${seq++}`;
  const r = await withTx(systemCtx("teste"), (tx) =>
    one<{ id: string }>(
      tx,
      `INSERT INTO social_accounts (organization_id, client_id, network, external_id, username, access_sealed)
       VALUES ($1, $2, $3, $4, 'padaria', $5) RETURNING id`,
      [
        owner.organizationId,
        clientId,
        network,
        externalId,
        seal("token-da-pagina", `acct:${owner.organizationId}:${clientId}:${network}`),
      ],
    ),
  );
  return { id: r.id, externalId };
}

/** Terça, 19h20 em Brasília, `weeks` semanas atrás (pelo menos 3 dias). */
function tuesday(weeks: number, hour = 19) {
  const base = new Date(Date.now() - 3 * DAY);
  const day = new Date(base.getTime() - ((base.getUTCDay() + 5) % 7) * DAY).toISOString().slice(0, 10);
  return new Date(Date.parse(`${day}T${String(hour).padStart(2, "0")}:20:00-03:00`) - weeks * 7 * DAY)
    .toISOString()
    .replace(".000Z", "+0000");
}

async function approved(owner: AuthContext, clientId: string, title: string) {
  const { contentId } = await createContent(owner, {
    clientId,
    title,
    channel: "facebook",
    format: "post",
    objective: "conversion",
    briefing: { text: "Avisar que o pão de queijo sai do forno às 16h todos os dias.", cta: "Venha provar" },
    slideCount: 1,
    mode: "ai",
    requestId: crypto.randomUUID(),
  });
  while (await processNextJob("teste-horarios")) {
    // processa a fila
  }
  const piece = await getContent(owner, contentId);
  const { approvalId } = await submitForApproval(owner, contentId, { versionId: piece.current!.id });
  await decideApproval(owner, approvalId, { decision: "approved", note: "Ok" });
  return contentId;
}

describe("melhor horário do perfil", () => {
  it("lê o histórico do Instagram página a página, ignora o que não serve e calcula", async () => {
    const { owner } = await newOrg();
    const { id: clientId } = await createClient(owner, { name: "Padaria" });
    const { externalId } = await account(owner, clientId, "instagram");
    const media = (i: number, hour: number, likes: number | undefined, extra = {}) => ({
      id: `m-${hour}-${i}`,
      timestamp: tuesday(i, hour),
      media_type: "IMAGE",
      media_product_type: "FEED",
      caption: "Pão  de queijo\nquentinho",
      like_count: likes,
      comments_count: 1,
      ...extra,
    });
    const net = fakeFetch([
      {
        match: new RegExp(`/${externalId}/media\\?.*after=2`),
        reply: () => ({
          json: { data: [...Array.from({ length: 8 }, (_, i) => media(i, 10, 19)), media(60, 10, 500)] },
        }),
      },
      {
        match: new RegExp(`/${externalId}/media`),
        reply: () => ({
          json: {
            data: [
              ...Array.from({ length: 6 }, (_, i) => media(i, 19, 59)),
              media(1, 7, undefined),
              media(2, 7, 900, { media_product_type: "AD" }),
            ],
            paging: { next: `https://graph.facebook.com/v23.0/${externalId}/media?after=2` },
          },
        }),
      },
    ]);
    setSocialFetch(net.fn);
    expect(await refreshPostHistory(owner, clientId)).toEqual({ posts: 14 });
    expect(net.calls).toHaveLength(2);
    expect(new Headers(net.calls[0]!.init.headers).get("authorization")).toBe("Bearer token-da-pagina");
    expect(net.calls.every((c) => !c.url.href.includes("token-da-pagina"))).toBe(true);

    const [t] = await clientBestTimes(owner, clientId);
    expect(t).toMatchObject({ network: "instagram", sample: 14, confidence: "baixa", error: null });
    expect(t!.slots[0]).toMatchObject({ weekday: 2, hour: 19, source: "historico", posts: 6 });
    // Ler de novo em seguida não repete a consulta nem duplica posts.
    await expect(refreshPostHistory(owner, clientId)).rejects.toThrow("acabou de ser atualizado");

    // Trocar o perfil ligado descarta o histórico do anterior.
    await withTx(systemCtx("teste"), (tx) =>
      tx.query("UPDATE social_accounts SET external_id = 'outro' WHERE client_id = $1", [clientId]),
    );
    expect((await clientBestTimes(owner, clientId))[0]).toMatchObject({ sample: 0, syncedAt: null });
  });

  it("a leitura diária registra a falha na conta, pede reconexão e respeita o acesso por cliente", async () => {
    const { owner } = await newOrg();
    const { id: clientId } = await createClient(owner, { name: "Oficina" });
    const { id } = await account(owner, clientId, "facebook");
    setSocialFetch(
      fakeFetch([
        {
          match: /published_posts/,
          reply: () => ({ status: 400, json: { error: { code: 190, message: "expired" } } }),
        },
        { match: /media/, reply: () => ({ json: { data: [] } }) },
      ]).fn,
    );
    // Lê poucas contas por vez: as de outros testes podem estar na frente.
    await withTx(systemCtx("teste"), (tx) =>
      tx.query("UPDATE social_accounts SET history_synced_at = now() WHERE id <> $1 AND history_synced_at IS NULL", [
        id,
      ]),
    );
    await syncDuePostHistory(new Date());
    const row = await withTx(systemCtx("teste"), (tx) =>
      maybeOne<{ status: string; history_error: string | null }>(
        tx,
        "SELECT status, history_error FROM social_accounts WHERE id = $1",
        [id],
      ),
    );
    expect(row).toMatchObject({ status: "reconnect", history_error: expect.stringContaining("expirou") });

    const outsider = await newOrg("Outra");
    await expect(clientBestTimes(outsider.owner, clientId)).rejects.toBeInstanceOf(NotFoundError);
    const viewer = await addMember(owner, "viewer").catch(() => null);
    if (viewer) await expect(schedulePlan(viewer, clientId)).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("agendar peças aprovadas", () => {
  it("duas pessoas confirmando a mesma lista: cada peça é agendada uma vez", async () => {
    const { owner } = await newOrg();
    const { id: clientId } = await createClient(owner, { name: "Café" });
    await account(owner, clientId, "facebook");
    await approved(owner, clientId, "Pão de queijo às 16h");
    await approved(owner, clientId, "Café da manhã");
    const plan = (await schedulePlan(owner, clientId)).map((p) => ({ contentId: p.contentId, when: p.suggestion!.at }));
    const both = await Promise.all([1, 2].map(() => scheduleApproved(owner, clientId, plan)));
    expect(both[0]!.scheduled + both[1]!.scheduled).toBe(2);
    expect(both[0]!.problems.length + both[1]!.problems.length).toBe(2);
    expect((await listPublications(owner, {})).filter((p) => p.status === "scheduled")).toHaveLength(2);
  });

  it("dá um dia livre a cada peça, agenda as escolhidas e não repete", async () => {
    const { owner } = await newOrg();
    const { id: clientId } = await createClient(owner, { name: "Café" });
    await account(owner, clientId, "facebook");
    const a = await approved(owner, clientId, "Pão de queijo às 16h");
    const b = await approved(owner, clientId, "Café da manhã");
    expect(await countUnscheduled(owner, clientId)).toBe(2);

    const plan = await schedulePlan(owner, clientId);
    expect(plan.map((p) => p.contentId).sort()).toEqual([a, b].sort());
    expect(plan.every((p) => p.blocked === null && p.accounts.length === 1)).toBe(true);
    const days = plan.map((p) => p.suggestion!.at.slice(0, 10));
    expect(new Set(days).size).toBe(2);

    const r = await scheduleApproved(owner, clientId, [
      { contentId: plan[0]!.contentId, when: plan[0]!.suggestion!.at },
      { contentId: plan[1]!.contentId, when: "2020-01-01T10:00:00-03:00" },
    ]);
    expect(r.scheduled).toBe(1);
    expect(r.problems).toEqual([expect.stringContaining("horário no futuro")]);
    const pubs = await listPublications(owner, { clientId });
    expect(pubs).toHaveLength(1);
    expect(pubs[0]).toMatchObject({ status: "scheduled", scheduledAt: plan[0]!.suggestion!.at });
    expect(await countUnscheduled(owner, clientId)).toBe(1);

    // O dia ocupado não volta a ser sugerido, e a peça agendada não entra de novo.
    const next = await suggestTimes(owner, { clientId, network: "facebook" });
    expect(next.some((s) => s.at === plan[0]!.suggestion!.at)).toBe(false);
    const again = await scheduleApproved(owner, clientId, [
      { contentId: plan[0]!.contentId, when: plan[1]!.suggestion!.at },
    ]);
    expect(again).toEqual({ scheduled: 0, problems: [expect.stringContaining("já foi agendada")] });
  });

  it("sem conta ligada, mostra o motivo em vez de agendar", async () => {
    const { owner } = await newOrg();
    const { id: clientId } = await createClient(owner, { name: "Livraria" });
    await approved(owner, clientId, "Lançamento da semana");
    expect(await schedulePlan(owner, clientId)).toEqual([
      expect.objectContaining({ blocked: "Conecte o Instagram ou o Facebook do cliente.", accounts: [] }),
    ]);
    expect((await clientBestTimes(owner, clientId))[0]).toMatchObject({ accountId: null, confidence: "inicial" });
  });
});
