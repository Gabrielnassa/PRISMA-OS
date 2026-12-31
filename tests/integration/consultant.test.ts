import crypto from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { many, systemCtx, withTx } from "../../src/server/db";
import { setProviderOverride } from "../../src/server/ai/gateway";
import type { AuthContext } from "../../src/server/auth/types";
import { ConflictError, ForbiddenError, IntegrationError, NotFoundError } from "../../src/server/errors";
import { processNextJob } from "../../src/server/jobs/worker";
import { createClient } from "../../src/server/services/clients";
import {
  assessAll,
  askConsultant,
  closeConversation,
  consultantView,
  requestTeamAnalysis,
  screenContext,
} from "../../src/server/services/consultant";
import { createContent } from "../../src/server/services/content";
import { createLead } from "../../src/server/services/leads";
import { updateMember } from "../../src/server/services/users";
import type { TeamBody } from "../../src/lib/consultant/team";
import { addMember, FakeProvider, newOrg } from "./helpers";

afterEach(() => setProviderOverride(undefined));

const sys = <T extends object>(sql: string, args: unknown[] = []) =>
  withTx(systemCtx("teste"), (tx) => many<T>(tx, sql, args));

async function drain() {
  while (await processNextJob("teste-consultor")) {
    // processa a fila
  }
}

async function setup() {
  const { owner } = await newOrg();
  const { id: clientId } = await createClient(owner, { name: "Clínica Aurora" });
  const ai = new FakeProvider();
  setProviderOverride(ai);
  const ask = (auth: AuthContext, question: string, contentId: string | null = null, id = crypto.randomUUID()) =>
    askConsultant(auth, { id, clientId, contentId, question });
  return { owner, clientId, ai, ask };
}

const piece = async (owner: AuthContext, clientId: string, title: string) =>
  (
    await createContent(owner, {
      clientId,
      title,
      channel: "instagram",
      format: "post",
      objective: "engagement",
      briefing: { text: "Mostrar os bastidores da clínica para quem ainda não conhece.", keyMessages: "", cta: "" },
      slideCount: 1,
      mode: "manual",
      requestId: crypto.randomUUID(),
    })
  ).contentId;

describe("observações por regra", () => {
  it("avalia cada cliente sem IA e respeita o acesso por cliente", async () => {
    const { owner, clientId } = await setup();
    setProviderOverride(null);
    const { id: other } = await createClient(owner, { name: "Outro Cliente" });
    const all = await assessAll(owner);
    expect(all.map((c) => c.clientId).sort()).toEqual([clientId, other].sort());
    expect(all[0]!.findings.length).toBeGreaterThan(0);

    const editor = await addMember(owner, "editor");
    await updateMember(owner, editor.userId, { role: "editor", isActive: true, clientIds: [clientId] });
    expect((await assessAll(editor)).map((c) => c.clientId)).toEqual([clientId]);
    await expect(consultantView(editor, other)).rejects.toBeInstanceOf(NotFoundError);
    expect(await screenContext(editor, `/clientes/${other}`)).toEqual({ clientId: null, contentId: null });

    const { owner: stranger } = await newOrg();
    await expect(consultantView(stranger, clientId)).rejects.toBeInstanceOf(NotFoundError);

    const view = await consultantView(owner, clientId);
    expect(view).toMatchObject({ clientName: "Clínica Aurora", messages: [], ai: { ready: false }, canAsk: true });
  });

  it("sabe de qual cliente e peça é a tela aberta", async () => {
    const { owner, clientId } = await setup();
    const contentId = await piece(owner, clientId, "Bastidores");
    const none = { clientId: null, contentId: null };
    expect(await screenContext(owner, `/clientes/${clientId}?aba=resultados`)).toEqual({ clientId, contentId: null });
    expect(await screenContext(owner, `/campanhas?cliente=${clientId}`)).toEqual({ clientId, contentId: null });
    expect(await screenContext(owner, `/conteudos/${contentId}/editar`)).toEqual({ clientId, contentId });
    expect(await screenContext(owner, "/calendario")).toEqual(none);
    expect(await screenContext(owner, `/clientes/${crypto.randomUUID()}`)).toEqual(none);
    expect(await screenContext(owner, "/clientes/nao-e-id")).toEqual(none);
  });
});

describe("conversa", () => {
  it("responde com os dados do cliente, a peça da tela e o histórico; repetir o envio não cobra de novo", async () => {
    const { owner, clientId, ai, ask } = await setup();
    const contentId = await piece(owner, clientId, "Bastidores da recepção");
    const id = crypto.randomUUID();
    await ask(owner, "Esta peça está boa?", contentId, id);
    await ask(owner, "Esta peça está boa?", contentId, id);
    expect(ai.calls).toBe(1);
    const sent = JSON.stringify(ai.requests[0]);
    expect(sent).toContain("Bastidores da recepção");
    expect(sent).toContain("O que as regras do sistema encontraram");

    await ask(owner, "E o que mais?");
    expect(JSON.stringify(ai.requests[1])).toContain("Esta peça está boa?");
    const view = await consultantView(owner, clientId, contentId);
    expect(view.messages.map((m) => m.kind)).toEqual(["question", "answer", "question", "answer"]);
    expect(view.messages[0]).toMatchObject({ authorName: "Pessoa Dona", content: { id: contentId } });
    expect(view.screen).toMatchObject({ id: contentId });

    // Conversa nova não leva a anterior.
    await closeConversation(owner, clientId);
    expect((await consultantView(owner, clientId)).messages).toEqual([]);
    await ask(owner, "Recomeçando");
    expect(JSON.stringify(ai.requests[2])).not.toContain("Esta peça está boa?");
  });

  it("dado pessoal de lead nunca vai para a IA", async () => {
    const { owner, clientId, ai, ask } = await setup();
    await createLead(owner, {
      clientId,
      name: "Joana Sigilosa",
      email: "joana.sigilosa@exemplo.com",
      phone: "11987654321",
      source: "direct",
    });
    await ask(owner, "Como estão os leads?");
    const sent = JSON.stringify(ai.requests[0]);
    expect(sent).toContain("Funil, leads recebidos em 90 dias");
    expect(sent).not.toMatch(/Joana|sigilosa|987654321/);
  });

  it("a falha da IA fica na conversa; sem IA e sem permissão não pergunta", async () => {
    const { owner, clientId, ai, ask } = await setup();
    ai.failures = [new IntegrationError("A IA recusou o pedido.", false)];
    await ask(owner, "O que melhorar?");
    const { messages } = await consultantView(owner, clientId);
    expect(messages.at(-1)).toMatchObject({ kind: "answer", status: "failed", error: "A IA recusou o pedido." });

    const viewer = await addMember(owner, "viewer");
    await updateMember(owner, viewer.userId, { role: "viewer", isActive: true, clientIds: [clientId] });
    expect((await consultantView(viewer, clientId)).canAsk).toBe(false);
    await expect(ask(viewer, "Posso?")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(requestTeamAnalysis(viewer, clientId)).rejects.toBeInstanceOf(ForbiddenError);
    const { owner: stranger } = await newOrg();
    await expect(ask(stranger, "E eu?")).rejects.toBeInstanceOf(NotFoundError);

    setProviderOverride(null);
    await expect(ask(owner, "E agora?")).rejects.toMatchObject({ code: "provider_not_configured" });
  });
});

describe("análise da equipe", () => {
  it("roda em segundo plano, deixa de fora quem não tem dado e conclui", async () => {
    const { owner, clientId, ai } = await setup();
    await requestTeamAnalysis(owner, clientId);
    await expect(requestTeamAnalysis(owner, clientId)).rejects.toBeInstanceOf(ConflictError);
    await expect(closeConversation(owner, clientId)).rejects.toBeInstanceOf(ConflictError);
    await drain();
    expect(ai.calls).toBe(3); // estratégia, criativo e conclusão
    const m = (await consultantView(owner, clientId)).messages.at(-1)!;
    expect(m).toMatchObject({ kind: "team", status: "done" });
    const body = m.body as TeamBody;
    expect(body.specialists.map((s) => s.id)).toEqual(["strategy", "creative"]);
    expect(body.skipped.map((s) => s.id)).toEqual(["traffic", "funnel"]);
    // Terminou: dá para pedir outra.
    await requestTeamAnalysis(owner, clientId);
    await drain();
  });

  it("um especialista falha e a análise segue; todos falham e a conversa mostra o erro", async () => {
    const { owner, clientId, ai } = await setup();
    ai.failures = [new IntegrationError("Fora do ar.", false)];
    await requestTeamAnalysis(owner, clientId);
    await drain();
    let last = (await consultantView(owner, clientId)).messages.at(-1)!;
    expect(last.status).toBe("done");
    expect((last.body as TeamBody).specialists).toHaveLength(1);
    expect((last.body as TeamBody).skipped.map((s) => s.why)).toContain("Fora do ar.");

    ai.failures = [new IntegrationError("Chave recusada.", false), new IntegrationError("Chave recusada.", false)];
    await requestTeamAnalysis(owner, clientId);
    await drain();
    last = (await consultantView(owner, clientId)).messages.at(-1)!;
    expect(last).toMatchObject({ status: "failed", body: null });
    expect(last.error).toContain("Chave recusada");
    const rows = await sys<{ status: string }>(
      "SELECT status FROM consultant_messages WHERE client_id = $1 AND status = 'running'",
      [clientId],
    );
    expect(rows).toEqual([]);
  });
});
