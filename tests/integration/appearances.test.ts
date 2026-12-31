import { afterEach, describe, expect, it } from "vitest";
import { addDays, dateInTimeZone } from "../../src/lib/ads/dates";
import { seal } from "../../src/server/crypto/secrets";
import { one, systemCtx, withTx } from "../../src/server/db";
import { ForbiddenError, NotFoundError, ValidationError } from "../../src/server/errors";
import { setSocialFetch } from "../../src/server/integrations/social/http";
import { processNextJob } from "../../src/server/jobs/worker";
import {
  getPeopleShown,
  partnerAppearances,
  peopleOptions,
  setPeopleShown,
} from "../../src/server/services/appearances";
import { createClient } from "../../src/server/services/clients";
import {
  createContent,
  decideApproval,
  getContent,
  saveVersion,
  submitForApproval,
} from "../../src/server/services/content";
import { uploadMedia } from "../../src/server/services/media";
import { addAuthorization, closeAuthorization, createPartner, getPartner } from "../../src/server/services/partners";
import { listPublications, schedulePublications } from "../../src/server/services/publications";
import type { AuthContext } from "../../src/server/auth/types";
import { fakeFetch } from "../support/fake-fetch";
import { addMember, newOrg, samplePng } from "./helpers";

afterEach(() => setSocialFetch(undefined));
const TODAY = dateInTimeZone(new Date(), "America/Sao_Paulo");
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();

async function drain() {
  while (await processNextJob("teste-direitos")) {
    // processa a fila
  }
}

async function setup() {
  const { owner } = await newOrg();
  const { id: clientId } = await createClient(owner, { name: "Padaria" });
  const { contentId } = await createContent(owner, {
    clientId,
    title: "Depoimento",
    channel: "facebook",
    format: "post",
    objective: "conversion",
    briefing: { text: "Mostrar a cliente contando o que achou do pão de queijo.", cta: "Venha provar" },
    slideCount: 1,
    mode: "ai",
    requestId: crypto.randomUUID(),
  });
  await drain();
  const piece = await getContent(owner, contentId);
  const { approvalId } = await submitForApproval(owner, contentId, { versionId: piece.current!.id });
  await decideApproval(owner, approvalId, { decision: "approved", note: "Ok" });
  const account = await withTx(systemCtx("teste"), (tx) =>
    one<{ id: string }>(
      tx,
      `INSERT INTO social_accounts (organization_id, client_id, network, external_id, username, access_sealed)
       VALUES ($1, $2, 'facebook', $3, 'padaria', $4) RETURNING id`,
      [
        owner.organizationId,
        clientId,
        crypto.randomUUID(),
        seal("token-da-pagina", `acct:${owner.organizationId}:${clientId}:facebook`),
      ],
    ),
  );
  const { id: partnerId } = await createPartner(owner, clientId, { kind: "ugc", name: "Marina Souza" });
  const schedule = (over: object = {}) =>
    schedulePublications(owner, { contentId, accountIds: [account.id], when: inDays(3), caption: "Oi", ...over });
  const authorize = (endsOn: string, channels: Array<"organico" | "anuncios"> = ["organico"]) =>
    addAuthorization(owner, partnerId, {
      subject: "Depoimento",
      channels,
      startsOn: addDays(TODAY, -10),
      endsOn,
      proofNote: "Termo assinado",
    });
  return { owner, clientId, contentId, partnerId, schedule, authorize };
}

describe("autorização de quem aparece", () => {
  it("sem autorização na data, não agenda; confirmando, agenda e fica registrado", async () => {
    const { owner, clientId, contentId, partnerId, schedule, authorize } = await setup();
    await setPeopleShown(owner, { contentId }, [partnerId]);
    await expect(schedule()).rejects.toMatchObject({
      fieldErrors: { rights: expect.stringContaining("Marina Souza: ") as string },
    });
    // Vale hoje, mas acaba antes do dia marcado.
    await authorize(addDays(TODAY, 1));
    await expect(schedule()).rejects.toThrow(/vale até/);
    expect((await getPeopleShown(owner, clientId, { contentId, versionId: null }))[0]!.problem).toBeNull();
    // Só para anúncio também não serve para post.
    await authorize(addDays(TODAY, 90), ["anuncios"]);
    await expect(schedule()).rejects.toBeInstanceOf(ValidationError);

    const { ids } = await schedule({ rightsConfirmed: true });
    const log = await withTx(systemCtx("teste"), (tx) =>
      one<{ metadata: { withoutAuthorization?: string } }>(
        tx,
        "SELECT metadata FROM audit_logs WHERE client_id = $1 AND action LIKE 'publication.%' ORDER BY created_at DESC LIMIT 1",
        [clientId],
      ),
    );
    expect(ids).toHaveLength(1);
    expect(log.metadata.withoutAuthorization).toContain("Marina Souza");
  });

  it("autorização revogada entre o agendamento e a hora: não publica nem tenta de novo", async () => {
    const { owner, contentId, partnerId, schedule, authorize } = await setup();
    await setPeopleShown(owner, { contentId }, [partnerId]);
    await authorize(addDays(TODAY, 90));
    const { ids } = await schedule();
    const { authorizations } = await getPartner(owner, partnerId);
    await closeAuthorization(owner, authorizations[0]!.id, "revogada");
    const meta = fakeFetch([]);
    setSocialFetch(meta.fn);
    await withTx(systemCtx("teste"), (tx) =>
      tx.query("UPDATE jobs SET run_after = now() - interval '1 minute' WHERE payload->>'publicationId' = $1", [
        ids[0],
      ]),
    );
    await drain();
    const [pub] = await listPublications(owner, { contentId });
    expect(pub).toMatchObject({ status: "failed", error: expect.stringContaining("revogou") as string });
    expect(meta.calls).toHaveLength(0);
  });

  it("marcar a foto vale para as peças que a usam", async () => {
    const { owner, clientId, contentId, partnerId, schedule } = await setup();
    const { id: mediaAssetId } = await uploadMedia(
      owner,
      clientId,
      { filename: "marina.png", data: samplePng(100, 100) },
      {},
    );
    await setPeopleShown(owner, { mediaAssetId }, [partnerId]);
    const { current } = await getContent(owner, contentId);
    const document = structuredClone(current!.document);
    document.slides[0]!.imageAssetId = mediaAssetId;
    const { versionId } = await saveVersion(owner, contentId, { document, baseVersionId: current!.id });
    const { approvalId } = await submitForApproval(owner, contentId, { versionId });
    await decideApproval(owner, approvalId, { decision: "approved", note: "Ok" });
    await expect(schedule()).rejects.toThrow(/Marina Souza/);
    expect(await getPeopleShown(owner, clientId, { mediaAssetId })).toMatchObject([
      { name: "Marina Souza", viaMedia: true, problem: expect.stringContaining("não há") as string },
    ]);
    expect((await peopleOptions(owner, clientId, [mediaAssetId])).byMedia).toEqual({ [mediaAssetId]: [partnerId] });
    expect(await partnerAppearances(owner, partnerId)).toMatchObject([
      { title: "Depoimento", live: 0 },
      { title: "marina.png", live: 0 },
    ]);
    await setPeopleShown(owner, { mediaAssetId }, []);
    expect(await getPeopleShown(owner, clientId, { mediaAssetId })).toEqual([]);
    expect((await schedule()).ids).toHaveLength(1);
  });

  it("isolamento: pessoa de outro cliente, outra agência e papel sem permissão", async () => {
    const a = await setup();
    const other = await createClient(a.owner, { name: "Outro" });
    const stranger = await createPartner(a.owner, other.id, { kind: "ugc", name: "Outra pessoa" });
    await expect(setPeopleShown(a.owner, { contentId: a.contentId }, [stranger.id])).rejects.toBeInstanceOf(
      ValidationError,
    );
    const b = await newOrg("Outra agência");
    await expect(setPeopleShown(b.owner, { contentId: a.contentId }, [])).rejects.toBeInstanceOf(NotFoundError);
    const viewer: AuthContext = await addMember(a.owner, "viewer");
    await expect(setPeopleShown(viewer, { contentId: a.contentId }, [])).rejects.toBeInstanceOf(ForbiddenError);
  });
});
