import { describe, expect, it } from "vitest";
import { many, systemCtx, withTx } from "../../src/server/db";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../../src/server/errors";
import type { AuthContext } from "../../src/server/auth/types";
import { addDays, dateInTimeZone } from "../../src/lib/ads/dates";
import { assessOne } from "../../src/server/services/consultant";
import { createClient } from "../../src/server/services/clients";
import { deleteClient, getClientDeletionSummary } from "../../src/server/services/deletion";
import { deleteMedia, uploadMedia } from "../../src/server/services/media";
import {
  addAuthorization,
  addDelivery,
  closeAuthorization,
  createPartner,
  deletePartner,
  getPartner,
  listPartners,
  movePartner,
  removeDelivery,
  updatePartner,
  type PartnerInput,
} from "../../src/server/services/partners";
import { addMember, giveAccess, newOrg, samplePng } from "./helpers";

const TODAY = dateInTimeZone(new Date(), "America/Sao_Paulo");
const marina: PartnerInput = {
  kind: "ugc",
  name: "Marina Souza",
  handle: "@marina",
  profileUrl: "https://instagram.com/marina",
  audience: 12_000,
  email: "Marina@Exemplo.com",
  phone: "(11) 98888-7777",
  notes: "Prefere contato à tarde",
};
const term = (over: object = {}) => ({
  subject: "Vídeo do depoimento",
  channels: ["organico" as const, "anuncios" as const],
  startsOn: addDays(TODAY, -60),
  endsOn: addDays(TODAY, 90),
  proofNote: "E-mail da Marina",
  ...over,
});

async function setup(input: PartnerInput = marina) {
  const { owner } = await newOrg();
  const client = await createClient(owner, { name: "Clínica" });
  const { id } = await createPartner(owner, client.id, input);
  return { owner, clientId: client.id, id };
}
const consultant = async (auth: AuthContext, clientId: string) =>
  (await assessOne(auth, clientId)).findings.filter((f) => f.area === "parcerias").map((f) => [f.id, f.tone]);

describe("parcerias", () => {
  it("cadastra, edita, muda de etapa e filtra", async () => {
    const { owner, clientId, id } = await setup();
    await createPartner(owner, clientId, { kind: "press", name: "Redação", handle: "Jornal da Cidade" });
    await updatePartner(owner, id, { ...marina, nextStep: "Mandar contrato", nextStepOn: addDays(TODAY, -1) });
    await movePartner(owner, id, "negociando");
    const p = await getPartner(owner, id);
    expect(p).toMatchObject({
      email: "marina@exemplo.com",
      phone: "(11) 98888-7777",
      stage: "negociando",
      nextStep: "Mandar contrato",
      overdue: true,
      authorization: null,
    });
    expect((await listPartners(owner, { kind: "press" })).items.map((x) => x.name)).toEqual(["Redação"]);
    expect((await listPartners(owner, { search: "marina" })).total).toBe(1);
    expect((await listPartners(owner, { search: "%" })).total).toBe(0);
    // O passo atrasado vem primeiro.
    expect((await listPartners(owner, { clientId })).items.map((x) => x.name)).toEqual(["Marina Souza", "Redação"]);
    await movePartner(owner, id, "recusado");
    expect((await getPartner(owner, id)).overdue).toBe(false);
  });

  it("recusa dados inválidos dizendo o campo", async () => {
    const { owner, clientId } = await setup();
    const bad = (over: object) => createPartner(owner, clientId, { ...marina, ...over });
    await expect(bad({ email: "sem arroba" })).rejects.toMatchObject({ fieldErrors: { email: "E-mail inválido." } });
    await expect(bad({ profileUrl: "javascript:alert(1)" })).rejects.toMatchObject({
      fieldErrors: { profileUrl: expect.stringContaining("https://") as string },
    });
    for (const nextStepOn of ["2026-13-45", "2026-02-30", "0000-01-01"])
      await expect(bad({ nextStepOn })).rejects.toBeInstanceOf(ValidationError);
  });

  it("autorização exige onde, prazo coerente e prova; a prova é do próprio cliente", async () => {
    const { owner, clientId, id } = await setup();
    await expect(addAuthorization(owner, id, term({ channels: [] }))).rejects.toMatchObject({
      fieldErrors: { channels: "Marque onde pode ser usado." },
    });
    await expect(addAuthorization(owner, id, term({ endsOn: addDays(TODAY, -90) }))).rejects.toMatchObject({
      fieldErrors: { endsOn: "O fim precisa ser depois do começo." },
    });
    await expect(addAuthorization(owner, id, term({ proofNote: "" }))).rejects.toMatchObject({
      fieldErrors: { proofNote: expect.any(String) as string },
    });
    const other = await createClient(owner, { name: "Outro cliente" });
    const file = { filename: "termo.png", data: samplePng(100, 100) };
    const wrong = await uploadMedia(owner, other.id, file, { kind: "document" });
    await expect(addAuthorization(owner, id, term({ proofMediaId: wrong.id }))).rejects.toBeInstanceOf(ValidationError);
    const proof = await uploadMedia(owner, clientId, file, {});
    await addAuthorization(owner, id, term({ proofMediaId: proof.id, proofNote: "" }));
    expect((await getPartner(owner, id)).authorizations).toMatchObject([
      { state: "vigente", channels: ["organico", "anuncios"], proof: { filename: "termo.png", removed: false } },
    ]);
    // Documento apagado da Mídia: a autorização continua e a tela avisa.
    await deleteMedia(owner, proof.id);
    expect((await getPartner(owner, id)).authorizations[0]!.proof!.removed).toBe(true);
  });

  it("o Consultor cobra autorização ausente, vencendo e vencida, até alguém encerrar", async () => {
    const { owner, clientId, id } = await setup();
    expect(await consultant(owner, clientId)).toEqual([]);
    await movePartner(owner, id, "entregue");
    expect(await consultant(owner, clientId)).toEqual([["rights-missing", "ruim"]]);
    await addAuthorization(owner, id, term({ endsOn: addDays(TODAY, 30) }));
    expect(await consultant(owner, clientId)).toEqual([["rights-expiring", "melhorar"]]);
    await addAuthorization(owner, id, term({ endsOn: addDays(TODAY, -1) }));
    expect(await consultant(owner, clientId)).toEqual([
      ["rights-expired", "ruim"],
      ["rights-expiring", "melhorar"],
    ]);
    const p = await getPartner(owner, id);
    expect(p.authorization!.state).toBe("vencida");
    const expired = p.authorizations.find((a) => a.state === "vencida")!;
    await closeAuthorization(owner, expired.id, "retirado");
    await expect(closeAuthorization(owner, expired.id, "revogada")).rejects.toBeInstanceOf(ConflictError);
    expect(await consultant(owner, clientId)).toEqual([["rights-expiring", "melhorar"]]);
    expect((await getPartner(owner, id)).authorizations.map((a) => a.state)).toEqual(["vencendo", "retirado"]);
  });

  it("entregas entram e saem", async () => {
    const { owner, id } = await setup();
    await addDelivery(owner, id, { title: "Vídeo", url: "https://exemplo.com/v", deliveredOn: TODAY });
    const [d] = (await getPartner(owner, id)).delivered;
    expect(d).toMatchObject({ title: "Vídeo", deliveredOn: TODAY });
    await removeDelivery(owner, d!.id);
    expect((await getPartner(owner, id)).deliveries).toBe(0);
  });

  it("papel de leitura vê o contato mascarado e não altera; outra agência não vê nada", async () => {
    const { owner, clientId, id } = await setup();
    const viewer = await addMember(owner, "viewer");
    await expect(getPartner(viewer, id)).rejects.toBeInstanceOf(NotFoundError);
    await giveAccess(owner, viewer, clientId);
    const seen = await getPartner(viewer, id);
    expect(seen).toMatchObject({ contactMasked: true, email: "m•••@exemplo.com", notes: "" });
    expect(seen.phone).not.toContain("98888");
    await expect(movePartner(viewer, id, "fechado")).rejects.toBeInstanceOf(ForbiddenError);
    const editor = await addMember(owner, "editor");
    await giveAccess(owner, editor, clientId);
    await expect(deletePartner(editor, id)).rejects.toBeInstanceOf(ForbiddenError);
    const stranger = (await newOrg()).owner;
    expect((await listPartners(stranger)).total).toBe(0);
    await expect(updatePartner(stranger, id, marina)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("excluir apaga tudo da pessoa, e a auditoria nunca guarda o contato", async () => {
    const { owner, clientId, id } = await setup();
    await addAuthorization(owner, id, term());
    await deletePartner(owner, id);
    await expect(getPartner(owner, id)).rejects.toBeInstanceOf(NotFoundError);
    const [left, log] = await withTx(systemCtx("test"), async (tx) => [
      await many(tx, "SELECT id FROM partner_authorizations WHERE client_id = $1", [clientId]),
      await many<{ metadata: unknown }>(
        tx,
        "SELECT action, entity_type, metadata FROM audit_logs WHERE client_id = $1",
        [clientId],
      ),
    ]);
    expect(left).toEqual([]);
    expect(JSON.stringify(log)).toContain("partner.deleted");
    expect(JSON.stringify(log)).not.toMatch(/Marina|marina@/);
  });

  it("excluir o cliente leva junto as parcerias com documento de prova", async () => {
    const { owner, clientId, id } = await setup();
    const proof = await uploadMedia(owner, clientId, { filename: "termo.png", data: samplePng(100, 100) }, {});
    await addAuthorization(owner, id, term({ proofMediaId: proof.id }));
    await addDelivery(owner, id, { title: "Vídeo", url: "", deliveredOn: TODAY });
    await withTx(systemCtx("test"), (tx) =>
      tx.query(
        "INSERT INTO jobs (organization_id, client_id, type, payload, idempotency_key) VALUES ($1, $2, 'seo.sync', '{}', $3)",
        [owner.organizationId, clientId, `seo.sync:${clientId}`],
      ),
    );
    // Uma leitura na fila não segura a exclusão.
    expect(await getClientDeletionSummary(owner, clientId)).toMatchObject({ partners: 1, inProgress: false });
    await deleteClient(owner, clientId, "Clínica");
    await expect(getPartner(owner, id)).rejects.toBeInstanceOf(NotFoundError);
  });
});
