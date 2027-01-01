import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { ValidationError } from "../../src/server/errors";
import { addMemory, createClient } from "../../src/server/services/clients";
import { addComment, createContent, getContent, listContents } from "../../src/server/services/content";
import { listInbox } from "../../src/server/services/inbox";
import { findIntakePage, receiveLead } from "../../src/server/services/lead-intake";
import { createLandingPage } from "../../src/server/services/landing-pages";
import { createLead, getLead, listLeads } from "../../src/server/services/leads";
import { quickSearch } from "../../src/server/services/search";
import { addMember, giveAccess, newOrg } from "./helpers";

/** Problemas que os testadores acharam usando o sistema como gente de verdade. */

async function setup() {
  const { owner } = await newOrg();
  const { id: clientId } = await createClient(owner, { name: "Clínica Saúde" });
  const editor = await addMember(owner, "editor");
  await giveAccess(owner, editor, clientId);
  return { owner, editor, clientId };
}
const titles = async (auth: Parameters<typeof listInbox>[0]) => (await listInbox(auth)).items.map((i) => i.title);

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
