import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { ForbiddenError, ValidationError } from "../../src/server/errors";
import { addMemory, createClient, listClients } from "../../src/server/services/clients";
import { addComment, createContent, getContent, listContents } from "../../src/server/services/content";
import { listInbox } from "../../src/server/services/inbox";
import { findIntakePage, receiveLead } from "../../src/server/services/lead-intake";
import { createLandingPage } from "../../src/server/services/landing-pages";
import { createLead, getLead, listLeads } from "../../src/server/services/leads";
import { quickSearch } from "../../src/server/services/search";
import { one, userCtx, withTx } from "../../src/server/db";
import { moveEditorialItem } from "../../src/server/services/editorial";
import { calendarEntries } from "../../src/server/services/month";
import { setPackage } from "../../src/server/services/packages";
import { inviteMember, listMembers } from "../../src/server/services/users";
import { addMember, authFor, giveAccess, newOrg, uniqueEmail } from "./helpers";

/** Problemas que os testadores acharam usando o sistema como gente de verdade. */

async function setup() {
  const { owner } = await newOrg();
  const { id: clientId } = await createClient(owner, { name: "Clínica Saúde" });
  const editor = await addMember(owner, "editor");
  await giveAccess(owner, editor, clientId);
  return { owner, editor, clientId };
}
const titles = async (auth: Parameters<typeof listInbox>[0]) => (await listInbox(auth)).items.map((i) => i.title);

describe("convite e calendário", () => {
  it("o convite já libera os clientes escolhidos, só os da agência", async () => {
    const { owner, clientId } = await setup();
    const other = await setup();
    const invite = async (role: "editor" | "admin") => {
      const email = uniqueEmail(role);
      const r = await inviteMember(owner, { name: "Pessoa", email, role, clientIds: [clientId, other.clientId] });
      return authFor(email, r.temporaryPassword);
    };
    expect((await listClients(await invite("editor"))).map((c) => c.id)).toEqual([clientId]);
    await invite("admin");
    const members = await listMembers(owner);
    expect(members.find((m) => m.role === "admin")!.clientIds).toEqual([]);
  });

  it("a pauta muda de dia dentro do mês dela, com permissão", async () => {
    const { owner, clientId } = await setup();
    await setPackage(owner, clientId, { posts: 2, carousels: 0, stories: 0, videos: 0, notes: "" });
    const month = "2027-03";
    const plan = await withTx(userCtx(owner.userId), async (tx) => {
      const p = await one<{ id: string }>(
        tx,
        "INSERT INTO editorial_plans (organization_id, client_id, month) VALUES ($1, $2, $3) RETURNING id",
        [owner.organizationId, clientId, `${month}-01`],
      );
      return one<{ id: string }>(
        tx,
        `INSERT INTO editorial_items (organization_id, client_id, plan_id, position, format, title, objective, planned_date)
         VALUES ($1, $2, $3, 1, 'post', 'Pauta', 'education', $4) RETURNING id`,
        [owner.organizationId, clientId, p.id, `${month}-10`],
      );
    });
    expect((await calendarEntries(owner, month))[0]!.move).toEqual({ kind: "pauta", id: plan.id });
    await moveEditorialItem(owner, plan.id, `${month}-31`);
    expect((await calendarEntries(owner, month))[0]!.date).toBe(`${month}-31`);
    await expect(moveEditorialItem(owner, plan.id, "2027-04-01")).rejects.toThrow(/mês/);
    await expect(moveEditorialItem(owner, plan.id, "2027-03-32")).rejects.toThrow(/inválida/);
    const viewer = await addMember(owner, "viewer");
    await expect(moveEditorialItem(viewer, plan.id, `${month}-12`)).rejects.toBeInstanceOf(ForbiddenError);
    const stranger = await setup();
    await expect(moveEditorialItem(stranger.owner, plan.id, `${month}-12`)).rejects.toThrow(/não encontrada/);
  });
});

describe("achados dos testadores", () => {
  it("campo só com espaços explica o que falta", async () => {
    const { owner, clientId } = await setup();
    await expect(createClient(owner, { name: "    " })).rejects.toThrow(/Informe o nome do cliente/);
    await expect(addMemory(owner, clientId, { kind: "preference", content: "   " })).rejects.toBeInstanceOf(
      ValidationError,
    );
  });

  it("peça montada à mão aproveita as mensagens e a chamada do pedido; a busca ignora acento", async () => {
    const { owner, editor, clientId } = await setup();
    const { contentId } = await createContent(owner, {
      clientId,
      title: "Três cuidados com a saúde",
      channel: "instagram",
      format: "carousel",
      objective: "education",
      briefing: {
        text: "Cuidados simples para o dia a dia.",
        keyMessages: "- Beba água\n2) Durma bem\n3 pausas por dia",
        cta: "Agende sua consulta",
      },
      slideCount: 5,
      mode: "manual",
      requestId: crypto.randomUUID(),
    });
    const doc = (await getContent(owner, contentId)).current!.document;
    expect(doc.slides.map((s) => s.fields.title)).toEqual([
      "Três cuidados com a saúde",
      "Beba água",
      "Durma bem",
      "3 pausas por dia",
      "Agende sua consulta",
    ]);
    expect(doc.cta).toBe("Agende sua consulta");

    expect((await quickSearch(owner, "SAUDE")).map((h) => h.kind).sort()).toEqual(["client", "content"]);
    expect((await listContents(owner, { search: "tres" })).total).toBe(1);

    await addComment(editor, contentId, { body: "Troquei a capa" });
    expect(await titles(owner)).toContain("Comentário em Três cuidados com a saúde");
    expect(await titles(editor)).toEqual([]);
  });

  it("lead novo e lead passado avisam quem cuida; telefone ilegível fica anotado", async () => {
    const { owner, editor, clientId } = await setup();
    const { leadUrl } = await createLandingPage(owner, clientId, { name: "Check-up", url: "https://clinica.example/" });
    const token = leadUrl.split("/").pop()!;
    const page = (await findIntakePage(token))!;
    await receiveLead(page, { nome: "Ana", email: "ana@exemplo.com", telefone: "abc!!" });
    const { items } = await listLeads(owner, { clientId });
    expect((await getLead(owner, items[0]!.id)).notes).toBe("Telefone informado: abc!!");
    expect(await titles(editor)).toContain("Lead novo: Ana");
    await createLead(owner, {
      clientId,
      name: "Bia",
      source: "other",
      email: "bia@exemplo.com",
      ownerId: editor.userId,
    });
    expect(await titles(editor)).toContain("Um lead agora é seu");
  });
});
