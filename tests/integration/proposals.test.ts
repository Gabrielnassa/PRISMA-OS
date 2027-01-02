import { describe, expect, it } from "vitest";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../../src/server/errors";
import { maybeOne, systemCtx, userCtx, withTx } from "../../src/server/db";
import { createClient, listClients } from "../../src/server/services/clients";
import { getFinanceMonth, listContracts } from "../../src/server/services/finance";
import { listInbox } from "../../src/server/services/inbox";
import {
  blankProposal,
  contractFromProposal,
  decideProposal,
  deleteProposal,
  getProposal,
  listProposals,
  publicProposal,
  reopenProposal,
  saveProposal,
  sendProposal,
  type ProposalInput,
} from "../../src/server/services/proposals";
import { addMember, newOrg } from "./helpers";

const NOW = new Date("2027-01-05T15:00:00Z");
const input: ProposalInput = {
  clientName: "Padaria Sol",
  validUntil: "2027-01-20",
  intro: "Vender mais pães.",
  items: [
    { description: "12 posts por mês", amount: "1.500,00", monthly: true },
    { description: "Anúncios", amount: "500", monthly: true },
    { description: "Ensaio de fotos", amount: "900", monthly: false },
  ],
  dueDay: 10,
  startsOn: "2027-01-15",
  months: 6,
  agency: "Agência Teste LTDA",
  client: "Padaria Sol ME",
  terms: "1. Serviço\nO combinado.",
};
const token = (url: string) => url.split("/").pop()!;
const accept = { decision: "accept", name: "Maria Souza", document: "529.982.247-25", agree: true };
const at = { ip: "10.1.1.1", now: NOW };

describe("propostas", () => {
  it("o cliente aceita pelo link e a proposta vira contrato e cobranças", async () => {
    const { owner } = await newOrg();
    const { id } = await saveProposal(owner, null, input);
    const { url } = await sendProposal(owner, id, NOW);
    expect(url).toMatch(/\/proposta\/[A-Za-z0-9_-]{30,}$/);
    // Com o link na rua, o texto não muda.
    await expect(saveProposal(owner, id, input)).rejects.toThrow(ConflictError);
    await expect(contractFromProposal(owner, id, NOW)).rejects.toThrow("ainda não aceitou");

    const seen = await publicProposal(token(url));
    expect(seen).toMatchObject({ clientName: "Padaria Sol", status: "sent", content: { dueDay: 10, months: 6 } });
    expect((await getProposal(owner, id)).openedAt).not.toBeNull();

    await expect(decideProposal(token(url), { ...accept, document: "123" }, at)).rejects.toThrow("CPF ou CNPJ");
    await expect(decideProposal(token(url), { ...accept, agree: false }, at)).rejects.toThrow("concorda");
    await decideProposal(token(url), accept, at);
    await expect(decideProposal(token(url), { decision: "decline", name: "Outra" }, at)).rejects.toThrow("já foi");
    const done = await getProposal(owner, id);
    expect(done).toMatchObject({ status: "accepted", decidedName: "Maria Souza", contentHash: expect.any(String) });
    // O link mostra o aceite, mas não repete o documento de quem aceitou.
    expect(JSON.stringify(await publicProposal(token(url)))).not.toContain("529.982");
    expect((await listInbox(owner)).items[0]).toMatchObject({ title: "Proposta aceita: Padaria Sol" });
    await expect(reopenProposal(owner, id)).rejects.toThrow(ConflictError);
    await expect(deleteProposal(owner, id)).rejects.toThrow(ConflictError);

    const { clientId } = await contractFromProposal(owner, id, NOW);
    await expect(contractFromProposal(owner, id, NOW)).rejects.toThrow("já foi criado");
    expect((await listClients(owner)).map((c) => c.name)).toEqual(["Padaria Sol"]);
    expect(await listContracts(owner)).toMatchObject([
      { clientId, monthlyFee: 2000, dueDay: 10, startsOn: "2027-01-15", endsOn: "2027-07-14" },
    ]);
    expect((await getFinanceMonth(owner, "2027-01", NOW)).charges).toMatchObject([
      { description: "Ensaio de fotos", amount: 900, dueOn: "2027-01-15" },
    ]);
    expect((await getFinanceMonth(owner, "2027-02", NOW)).charges).toMatchObject([{ amount: 2000 }]);
  });

  it("virar contrato é tudo ou nada, e usa o cliente que já tem o nome", async () => {
    const { owner } = await newOrg();
    const accepted = async (clientName: string) => {
      const { id } = await saveProposal(owner, null, { ...input, clientName });
      await decideProposal(token((await sendProposal(owner, id, NOW)).url), accept, at);
      return id;
    };
    // Falha na última cobrança: nada do que veio antes fica gravado.
    const id = await accepted("Padaria Sol");
    const setAmount = (amount: number) =>
      withTx(systemCtx("teste"), (tx) =>
        tx.query(
          `UPDATE proposals SET content = jsonb_set(content, '{items}', (content->'items') || $2::jsonb) WHERE id = $1`,
          [id, JSON.stringify([{ description: "Item quebrado", amount, monthly: false }])],
        ),
      );
    await setAmount(-5);
    await expect(contractFromProposal(owner, id, NOW)).rejects.toThrow(ValidationError);
    expect(await listClients(owner)).toEqual([]);
    expect((await getFinanceMonth(owner, "2027-01", NOW)).charges).toEqual([]);

    // Cliente cadastrado à parte com o mesmo nome: a proposta liga nele.
    const other = await accepted("Mercado Lua");
    const { id: known } = await createClient(owner, { name: "Mercado Lua" });
    expect(await contractFromProposal(owner, other, NOW)).toEqual({ clientId: known });
    expect((await getFinanceMonth(owner, "2027-01", NOW)).charges).toHaveLength(1);
    // Já com contrato, não troca em silêncio.
    const again = await accepted("Mercado Lua");
    await expect(contractFromProposal(owner, again, NOW)).rejects.toThrow("já tem contrato");
    expect((await getFinanceMonth(owner, "2027-01", NOW)).charges).toHaveLength(1);
    // Duas propostas do mesmo cliente no mesmo instante: só uma vira contrato.
    for (const name of ["Oficina Um", "Oficina Dois", "Oficina Três"]) {
      await createClient(owner, { name });
      const ids = [await accepted(name), await accepted(name)];
      const both = await Promise.allSettled(ids.map((p) => contractFromProposal(owner, p, NOW)));
      expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    }
  });

  it("recusa avisa com o motivo; voltar para rascunho derruba o link; vencida não aceita", async () => {
    const { owner } = await newOrg();
    const { id } = await saveProposal(owner, null, input);
    const first = token((await sendProposal(owner, id, NOW)).url);
    const second = token((await sendProposal(owner, id, NOW)).url);
    expect(await publicProposal(first)).toBeNull();
    await decideProposal(second, { decision: "decline", name: "Maria Souza", note: "Caro para agora" }, at);
    expect((await listInbox(owner)).items[0]!.body).toContain("Caro para agora");

    await reopenProposal(owner, id);
    expect(await publicProposal(second)).toBeNull();
    expect(await getProposal(owner, id)).toMatchObject({ status: "draft", decidedName: null, declineNote: null });
    await saveProposal(owner, id, { ...input, items: [{ description: "8 posts", amount: 1000, monthly: true }] });
    const third = token((await sendProposal(owner, id, NOW)).url);
    await expect(decideProposal(third, accept, { ip: null, now: new Date("2027-01-22T12:00:00Z") })).rejects.toThrow(
      "venceu",
    );
    await reopenProposal(owner, id);
    await expect(sendProposal(owner, id, new Date("2027-01-22T12:00:00Z"))).rejects.toThrow("validade");
    await deleteProposal(owner, id);
    expect(await listProposals(owner)).toEqual([]);
  });

  it("confere os campos e guarda os dados da agência para a próxima", async () => {
    const { owner } = await newOrg();
    for (const bad of [{ items: [] }, { dueDay: 40 }, { months: 0 }, { startsOn: "2027-02-30" }, { clientName: "" }])
      await expect(saveProposal(owner, null, { ...input, ...bad })).rejects.toThrow(ValidationError);
    expect((await blankProposal(owner, NOW)).content.terms).toContain("Verba de anúncios");
    await saveProposal(owner, null, input);
    expect((await blankProposal(owner, NOW)).content).toMatchObject({
      agency: "Agência Teste LTDA",
      client: "",
      items: [],
      terms: input.terms,
    });
  });

  it("só a administração da própria agência vê, também no banco", async () => {
    const { owner } = await newOrg();
    const other = await newOrg("Outra");
    const editor = await addMember(owner, "editor");
    const { id } = await saveProposal(owner, null, input);
    await expect(listProposals(editor)).rejects.toThrow(ForbiddenError);
    await expect(getProposal(other.owner, id)).rejects.toThrow(NotFoundError);
    await expect(sendProposal(other.owner, id, NOW)).rejects.toThrow(NotFoundError);
    for (const a of [editor, other.owner])
      expect(
        await withTx(userCtx(a.userId), (tx) => maybeOne(tx, "SELECT id FROM proposals WHERE id = $1", [id])),
      ).toBeNull();
    await expect(publicProposal("x".repeat(32))).resolves.toBeNull();
  });
});
