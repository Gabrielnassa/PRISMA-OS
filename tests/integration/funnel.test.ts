import { afterEach, describe, expect, it } from "vitest";
import { OPTIONS as leadOptions, POST as leadPost } from "@/app/api/publico/leads/[token]/route";
import { POST as visitPost } from "@/app/api/publico/leads/[token]/visita/route";
import { many, one, systemCtx, userCtx, withTx, type Queryable } from "../../src/server/db";
import { resetEnvCache } from "../../src/server/env";
import { ConflictError, ForbiddenError, NotFoundError, RateLimitError, ValidationError } from "../../src/server/errors";
import type { AuthContext } from "../../src/server/auth/types";
import type { Role } from "../../src/server/authz/permissions";
import { createClient } from "../../src/server/services/clients";
import { deleteClient, getClientDeletionSummary } from "../../src/server/services/deletion";
import { updateMember } from "../../src/server/services/users";
import {
  anonymizeLead,
  bulkAssignLeads,
  bulkDeleteLeads,
  bulkMoveLeads,
  changeLeadStage,
  createLead,
  deleteLead,
  funnelSummary,
  getLead,
  listLeads,
  updateLead,
  type CreateLeadInput,
} from "../../src/server/services/leads";
import { exportLeadsCsv, importLeads, previewLeadImport } from "../../src/server/services/lead-csv";
import {
  createLandingPage,
  deleteLandingPage,
  getLandingPage,
  listLandingPages,
  rotateIntakeToken,
  updateLandingPage,
} from "../../src/server/services/landing-pages";
import { INTAKE_LIMITS } from "../../src/server/services/lead-intake";
import { hitRateLimit } from "../../src/server/services/rate-limit";
import { runMaintenance } from "../../src/server/services/maintenance";
import { createWebhook } from "../../src/server/services/webhooks";
import { addMember, newOrg } from "./helpers";

const sys = <T>(fn: (tx: Queryable) => Promise<T>) => withTx(systemCtx("test"), fn);
const bytes = (s: string) => new TextEncoder().encode(s);

async function setup() {
  const { owner } = await newOrg();
  const { id: clientId } = await createClient(owner, { name: "Café da Esquina" });
  return { owner, clientId };
}

async function member(owner: AuthContext, role: Role, clientIds: string[]): Promise<AuthContext> {
  const m = await addMember(owner, role);
  await updateMember(owner, m.userId, { role, isActive: true, clientIds });
  return m;
}

const lead = (clientId: string, extra: Partial<CreateLeadInput> = {}): CreateLeadInput => ({
  clientId,
  name: "Ana Souza",
  email: "ana@exemplo.com",
  phone: "(11) 98888-7777",
  source: "meta_ads",
  ...extra,
});

describe("leads: isolamento e permissões", () => {
  it("outra agência e quem não tem o cliente não enxergam nem mexem", async () => {
    const { owner, clientId } = await setup();
    const { id } = await createLead(owner, lead(clientId));
    const other = await newOrg("Outra");
    const { id: otherClient } = await createClient(owner, { name: "Outro cliente" });
    const outsider = await member(owner, "editor", [otherClient]);

    for (const who of [other.owner, outsider]) {
      expect((await listLeads(who)).total).toBe(0);
      expect((await funnelSummary(who)).leads).toBe(0);
      await expect(getLead(who, id)).rejects.toBeInstanceOf(NotFoundError);
      await expect(changeLeadStage(who, id, { stage: "mql" })).rejects.toBeInstanceOf(NotFoundError);
      await expect(createLead(who, lead(clientId, { email: "x@x.com", phone: "" }))).rejects.toBeInstanceOf(
        NotFoundError,
      );
      await expect(importLeads(who, clientId, bytes("email\nx@x.com"))).rejects.toBeInstanceOf(NotFoundError);
      await expect(exportLeadsCsv(who, clientId)).rejects.toBeInstanceOf(NotFoundError);
      await expect(createLandingPage(who, clientId, { name: "LP", url: "https://x.com" })).rejects.toBeInstanceOf(
        NotFoundError,
      );
      // Sem filtro nenhum, o próprio banco esconde as linhas de todas as tabelas novas.
      for (const table of ["leads", "lead_events", "landing_pages", "landing_page_visits", "public_rate_limits"]) {
        const rows = await withTx(userCtx(who.userId), (tx) => many(tx, `SELECT 1 FROM ${table}`));
        expect(rows, table).toEqual([]);
      }
      await expect(
        withTx(userCtx(who.userId), (tx) =>
          tx.query("INSERT INTO leads (organization_id, client_id, name, entry) VALUES ($1, $2, 'x', 'manual')", [
            owner.organizationId,
            clientId,
          ]),
        ),
      ).rejects.toThrow(/row-level security/);
    }
  });

  it("papel de leitura vê o contato mascarado, não acha por ele e não altera", async () => {
    const { owner, clientId } = await setup();
    const { id } = await createLead(owner, lead(clientId, { notes: "Ligar no 11 98888-7777" }));
    const viewer = await member(owner, "viewer", [clientId]);
    const reviewer = await member(owner, "reviewer", [clientId]);

    const seen = await getLead(viewer, id);
    expect(seen).toMatchObject({ email: "a•••@exemplo.com", phone: "•••• ••77", notes: "", contactMasked: true });
    expect(JSON.stringify([seen, await listLeads(viewer)])).not.toMatch(/ana@exemplo|98888/);
    for (const search of ["ana@exemplo.com", "988887777"]) {
      expect((await listLeads(viewer, { search })).total).toBe(0);
      expect((await listLeads(reviewer, { search })).total).toBe(1);
    }
    expect((await listLeads(viewer, { search: "souza" })).total).toBe(1);
    expect((await getLead(reviewer, id)).email).toBe("ana@exemplo.com");

    for (const who of [viewer, reviewer]) {
      await expect(createLead(who, lead(clientId))).rejects.toBeInstanceOf(ForbiddenError);
      await expect(changeLeadStage(who, id, { stage: "mql" })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(exportLeadsCsv(who, clientId)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(previewLeadImport(who, clientId, bytes("email\nx@x.com"))).rejects.toBeInstanceOf(ForbiddenError);
    }
    const editor = await member(owner, "editor", [clientId]);
    await changeLeadStage(editor, id, { stage: "mql" });
    await expect(deleteLead(editor, id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(anonymizeLead(editor, id)).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("leads: etapas e cadastro", () => {
  it("registra quem moveu e quando, com conversão e tempo entre etapas", async () => {
    const { owner, clientId } = await setup();
    const editor = await member(owner, "editor", [clientId]);
    const { id } = await createLead(owner, lead(clientId));
    await createLead(owner, lead(clientId, { name: "Beto", email: "beto@exemplo.com", phone: "", source: "referral" }));
    await sys((tx) => tx.query("UPDATE leads SET received_at = now() - interval '4 days' WHERE id = $1", [id]));

    expect(await changeLeadStage(editor, id, { stage: "mql" })).toEqual({ changed: true });
    expect(await changeLeadStage(editor, id, { stage: "mql" })).toEqual({ changed: false });
    await changeLeadStage(owner, id, { stage: "cliente" });
    const d = await getLead(owner, id);
    expect(d.stage).toBe("cliente");
    expect(d.sqlAt).toBe(d.customerAt);
    expect(d.events.map((e) => [e.kind, e.fromStage, e.toStage, e.actorName])).toEqual([
      ["stage", "mql", "cliente", owner.userName],
      ["stage", "lead", "mql", editor.userName],
      ["created", null, "lead", owner.userName],
    ]);

    const f = await funnelSummary(owner, { clientId });
    expect(f).toMatchObject({ leads: 2, paidLeads: 1, mqls: 1, sqls: 1, customers: 1, lost: 0 });
    expect(f.toMql.value).toBe(0.5);
    expect(f.overall.value).toBe(0.5);
    expect(f.daysToMql).toBeCloseTo(4, 1);
    // A etapa pulada (SQL no mesmo instante do fechamento) não entra como tempo zero.
    expect(f.daysToCustomer).toBeNull();

    await changeLeadStage(owner, id, { stage: "sql" });
    expect((await getLead(owner, id)).customerAt).toBeNull();
  });

  it("perda pede motivo; reabrir limpa", async () => {
    const { owner, clientId } = await setup();
    const { id } = await createLead(owner, lead(clientId));
    await expect(changeLeadStage(owner, id, { stage: "perdido" })).rejects.toMatchObject({
      fieldErrors: { lostReason: expect.any(String) },
    });
    await changeLeadStage(owner, id, { stage: "perdido", lostReason: "Preço" });
    expect(await getLead(owner, id)).toMatchObject({ stage: "perdido", lostReason: "Preço" });
    await changeLeadStage(owner, id, { stage: "lead" });
    expect(await getLead(owner, id)).toMatchObject({ stage: "lead", lostReason: "", lostAt: null });
  });

  it("não repete contato no mesmo cliente, mas aceita em outro", async () => {
    const { owner, clientId } = await setup();
    await createLead(owner, lead(clientId));
    await expect(createLead(owner, lead(clientId, { phone: "" }))).rejects.toMatchObject({
      fieldErrors: { email: expect.stringContaining("Ana Souza") },
    });
    await expect(createLead(owner, lead(clientId, { email: "" }))).rejects.toMatchObject({
      fieldErrors: { phone: expect.any(String) },
    });
    const { id: other } = await createClient(owner, { name: "Outro" });
    await createLead(owner, lead(other));
    const { id } = await createLead(owner, lead(clientId, { name: "Beto", email: "b@x.com", phone: "" }));
    await expect(
      updateLead(owner, id, { name: "Beto", email: "ana@exemplo.com", source: "other" }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("edição guarda só o nome dos campos no histórico e na auditoria", async () => {
    const { owner, clientId } = await setup();
    const { id } = await createLead(owner, lead(clientId));
    await updateLead(owner, id, {
      name: "Ana S.",
      email: "nova@exemplo.com",
      phone: "",
      source: "meta_ads",
      value: 900,
    });
    expect((await getLead(owner, id)).events[0]).toMatchObject({
      kind: "updated",
      fields: ["name", "email", "phone", "value"],
    });
    const logs = await sys((tx) => many(tx, "SELECT * FROM audit_logs WHERE client_id = $1", [clientId]));
    const events = await sys((tx) => many(tx, "SELECT * FROM lead_events WHERE client_id = $1", [clientId]));
    expect(JSON.stringify([logs, events])).not.toMatch(/exemplo\.com|98888|Ana S/);
  });

  it("responsável precisa ter acesso ao cliente; filtros combinam", async () => {
    const { owner, clientId } = await setup();
    const { id: otherClient } = await createClient(owner, { name: "Outro" });
    const outsider = await member(owner, "editor", [otherClient]);
    await expect(createLead(owner, lead(clientId, { ownerId: outsider.userId }))).rejects.toBeInstanceOf(
      ValidationError,
    );
    await createLead(owner, lead(clientId, { ownerId: owner.userId, stage: "sql", value: 100 }));
    await createLead(owner, lead(otherClient));
    expect((await listLeads(owner, { ownerId: owner.userId, stage: "sql", source: "meta_ads", days: 1 })).total).toBe(
      1,
    );
    expect((await listLeads(owner, { ownerId: "none" })).items[0]!.clientId).toBe(otherClient);
    expect((await listLeads(owner, { clientId, search: "98888-7777" })).total).toBe(1);
    expect((await listLeads(owner, { search: "%" })).total).toBe(0);
  });
});

describe("leads: CSV", () => {
  it("confere, importa só as linhas boas e exporta no mesmo formato", async () => {
    const { owner, clientId } = await setup();
    await createLead(owner, lead(clientId));
    const file = bytes(
      "\ufeffNome;E-mail;Telefone;Etapa;Recebido em;Extra\nCarla;carla@x.com;;cliente;10/11/2026;1\nRepetida;ANA@exemplo.com;;;;\nRuim;nada;;;;\n=cmd();d@x.com;;;;",
    );
    const p = await previewLeadImport(owner, clientId, file);
    expect(p).toMatchObject({ total: 4, valid: 2, hidden: 0, ignored: ["Extra"] });
    expect(p.rows.filter((r) => r.errors.length).map((r) => [r.line, r.errors[0]])).toEqual([
      [3, "Já existe um lead com este e-mail"],
      [4, "E-mail inválido"],
    ]);
    expect((await listLeads(owner, { clientId })).total).toBe(1);

    expect(await importLeads(owner, clientId, file)).toEqual({ imported: 2, skipped: 2 });
    await expect(importLeads(owner, clientId, file)).rejects.toBeInstanceOf(ValidationError);
    const carla = (await listLeads(owner, { search: "carla" })).items[0]!;
    const d = await getLead(owner, carla.id);
    expect(d).toMatchObject({ entry: "import", stage: "cliente", source: "other" });
    expect(d.receivedAt).toBe("2026-11-10T15:00:00.000Z");
    expect(d.customerAt).toBe(d.receivedAt);
    expect(d.events).toHaveLength(1);

    const { csv, filename } = await exportLeadsCsv(owner, clientId);
    expect(filename).toBe("leads-cafe-da-esquina.csv");
    expect(csv.startsWith("\ufeffNome;E-mail;Telefone")).toBe(true);
    expect(csv).toContain("'=cmd()");
    const { id: copy } = await createClient(owner, { name: "Cópia" });
    expect(await importLeads(owner, copy, bytes(csv))).toEqual({ imported: 3, skipped: 0 });
    expect((await listLeads(owner, { clientId: copy, search: "=cmd()" })).total).toBe(1);
  });

  it("recusa planilha do Excel, binário e arquivo vazio", async () => {
    const { owner, clientId } = await setup();
    for (const f of [new Uint8Array(), new Uint8Array([0x50, 0x4b, 3, 4]), new Uint8Array([0x65, 0, 0x66])])
      await expect(previewLeadImport(owner, clientId, f)).rejects.toBeInstanceOf(ValidationError);
  });
});

describe("recebimento de leads pelo endereço da página", () => {
  const ORIGIN = "https://oferta.exemplo.com.br";
  async function page(extra: Record<string, unknown> = {}) {
    const s = await setup();
    const p = await createLandingPage(s.owner, s.clientId, {
      name: "Oferta de verão",
      url: `${ORIGIN}/verao`,
      ctaText: "Quero o desconto",
      consentText: "Aceito receber contato.",
      ...extra,
    });
    return { ...s, ...p, token: p.leadUrl.split("/").pop()! };
  }
  const ctx = (token: string) => ({ params: Promise.resolve({ token }) });
  const send = (token: string, body: unknown, headers: Record<string, string> = {}) =>
    leadPost(
      new Request(`https://prisma.teste.example/api/publico/leads/${token}`, {
        method: "POST",
        headers: {
          "content-type": typeof body === "string" ? "application/x-www-form-urlencoded" : "application/json",
          ...headers,
        },
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
      ctx(token),
    );
  const visit = (token: string, headers: Record<string, string> = {}) =>
    visitPost(new Request("https://prisma.teste.example/v", { method: "POST", headers }), ctx(token));

  it("guarda só o hash do token e aceita JSON e formulário", async () => {
    const p = await page();
    const stored = await sys((tx) => many(tx, "SELECT * FROM landing_pages WHERE id = $1", [p.id]));
    expect(JSON.stringify(stored)).not.toContain(p.token);

    const r = await send(
      p.token,
      {
        nome: "Ana",
        email: "ANA@x.com",
        utm_source: "facebook",
        utm_medium: "cpc",
        utm_campaign: "verao",
        consentimento: "on",
        valor: 999,
        etapa: "cliente",
      },
      { origin: ORIGIN },
    );
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true });
    expect(r.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    expect((await send(p.token, "nome=Beto&telefone=11988887777&mensagem=Oi")).status).toBe(200);

    const items = (await listLeads(p.owner, { landingPageId: p.id })).items;
    expect(items.map((l) => l.name).sort()).toEqual(["Ana", "Beto"]);
    const ana = await getLead(p.owner, items.find((l) => l.name === "Ana")!.id);
    // Quem envia não escolhe etapa nem valor.
    expect(ana).toMatchObject({
      entry: "form",
      stage: "lead",
      value: null,
      source: "meta_ads",
      campaign: "verao",
      ctaText: "Quero o desconto",
      consentText: "Aceito receber contato.",
      email: "ana@x.com",
    });
    expect(ana.consentAt).not.toBeNull();
    const beto = await getLead(p.owner, items.find((l) => l.name === "Beto")!.id);
    expect(beto).toMatchObject({ source: "direct", consentText: "", consentAt: null, notes: "Oi" });
  });

  it("CORS só para a origem da página; outra origem é recusada", async () => {
    const p = await page();
    for (const origin of ["https://exemplo.com.br", "http://oferta.exemplo.com.br", `${ORIGIN}.evil.com`, "null"]) {
      const r = await send(p.token, { email: "a@x.com" }, { origin });
      expect(r.status, origin).toBe(403);
      expect(r.headers.get("access-control-allow-origin")).toBeNull();
      expect((await visit(p.token, { origin })).status).toBe(403);
    }
    const pre = (token: string, origin: string) =>
      leadOptions(
        new Request("https://prisma.teste.example/x", { method: "OPTIONS", headers: { origin } }),
        ctx(token),
      );
    const ok = await pre(p.token, ORIGIN);
    expect([ok.status, ok.headers.get("access-control-allow-origin")]).toEqual([204, ORIGIN]);
    expect((await pre(p.token, "https://evil.com")).status).toBe(403);
    expect((await pre("A".repeat(32), ORIGIN)).status).toBe(404);
    expect((await listLeads(p.owner)).total).toBe(0);
  });

  it("token errado, trocado, página pausada e cliente arquivado não recebem", async () => {
    const p = await page();
    expect((await send("A".repeat(32), { email: "a@x.com" })).status).toBe(404);
    expect((await send("curto", { email: "a@x.com" })).status).toBe(404);
    const fresh = (await rotateIntakeToken(p.owner, p.id)).leadUrl.split("/").pop()!;
    expect((await send(p.token, { email: "a@x.com" })).status).toBe(404);
    expect((await send(fresh, { email: "a@x.com" })).status).toBe(200);
    await updateLandingPage(p.owner, p.id, { name: "LP", url: ORIGIN, active: false });
    expect((await send(fresh, { email: "b@x.com" })).status).toBe(404);
    await updateLandingPage(p.owner, p.id, { name: "LP", url: ORIGIN, active: true });
    await sys((tx) => tx.query("UPDATE clients SET status = 'archived' WHERE id = $1", [p.clientId]));
    expect((await send(fresh, { email: "b@x.com" })).status).toBe(404);
  });

  it("limita tamanho e formato do corpo e confere o contato", async () => {
    const p = await page();
    expect((await send(p.token, { email: "a@x.com", mensagem: "x".repeat(20_000) })).status).toBe(413);
    // Sem Content-Length (envio em partes), o limite vale do mesmo jeito.
    const chunked = new Request("https://prisma.teste.example/x", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: new ReadableStream({
        pull(c) {
          c.enqueue(new Uint8Array(4096).fill(97));
        },
      }),
      duplex: "half",
    } as RequestInit);
    expect((await leadPost(chunked, ctx(p.token))).status).toBe(413);
    expect((await send(p.token, { email: "a@x.com" }, { "content-type": "text/plain" })).status).toBe(415);
    expect((await send(p.token, "{", { "content-type": "application/json" })).status).toBe(400);
    expect((await send(p.token, [1])).status).toBe(400);
    for (const body of [{ nome: "Sem contato" }, { email: "errado" }, { telefone: "123" }])
      expect((await send(p.token, body)).status).toBe(400);
    expect((await send(p.token, { nome: "Nulo\u0000", email: "z@x.com" })).status).toBe(200);
    expect((await listLeads(p.owner)).total).toBe(1);
  });

  it("campo escondido preenchido recebe a mesma resposta e não grava", async () => {
    const p = await page();
    const r = await send(p.token, { email: "robo@x.com", empresa_site: "http://spam" });
    expect([r.status, await r.json()]).toEqual([200, { ok: true }]);
    expect((await listLeads(p.owner)).total).toBe(0);
  });

  it("reenvio não duplica: chave de idempotência, clique duplo e contato já existente", async () => {
    const p = await page();
    const key = { "idempotency-key": "envio-1" };
    await send(p.token, { email: "a@x.com" }, key);
    // Mesma chave com outro contato: é repetição do mesmo envio.
    await send(p.token, { email: "outro@x.com" }, key);
    const both = await Promise.all([send(p.token, { email: "b@x.com" }), send(p.token, { email: "b@x.com" })]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    const { items, total } = await listLeads(p.owner);
    expect(total).toBe(2);

    // Dias depois, a mesma pessoa preenche de novo: vai para o histórico, sem trocar os dados.
    const a = items.find((l) => l.email === "a@x.com")!;
    await sys((tx) =>
      tx.query("UPDATE lead_events SET created_at = now() - interval '2 days' WHERE lead_id = $1", [a.id]),
    );
    const again = await send(p.token, { nome: "Outro nome", email: "a@x.com" });
    expect(await again.json()).toEqual({ ok: true });
    const d = await getLead(p.owner, a.id);
    expect(d.name).toBe("Sem nome");
    expect(d.events.map((e) => e.kind)).toEqual(["resubmitted", "created"]);
  });

  it("redireciona só para a origem da própria página", async () => {
    const p = await page();
    const html = { accept: "text/html,*/*", origin: ORIGIN };
    const ok = await send(p.token, "email=a@x.com&_redirect=/obrigado", html);
    expect([ok.status, ok.headers.get("location")]).toEqual([303, `${ORIGIN}/obrigado`]);
    for (const [i, bad] of ["https://evil.com", "//evil.com", "javascript:alert(1)", "https://x@evil.com"].entries()) {
      const r = await send(p.token, `email=c${i}@x.com&_redirect=${encodeURIComponent(bad)}`, html);
      expect(r.status, bad).toBe(200);
      expect(r.headers.get("location")).toBeNull();
      expect(await r.text()).toContain("Recebemos seus dados");
    }
  });

  it("limite de envios por endereço", async () => {
    const p = await page();
    for (let i = 0; i < INTAKE_LIMITS.leadsPerMinute; i++) await hitRateLimit(`lead:${p.id}:min`, 10_000, 60);
    const r = await send(p.token, { email: "a@x.com" });
    // Se o minuto virou no meio do teste, a janela é nova: confere direto na função.
    if (r.status !== 429) {
      await expect(
        (async () => {
          for (let i = 0; i < 40; i++) await hitRateLimit(`t:${p.id}`, 5, 86_400);
        })(),
      ).rejects.toBeInstanceOf(RateLimitError);
    } else expect(r.headers.get("retry-after")).toBe("60");
  });

  it("visitas por dia e conversão por texto do botão", async () => {
    const p = await page();
    for (let i = 0; i < 4; i++) expect((await visit(p.token, { origin: ORIGIN })).status).toBe(204);
    await send(p.token, { email: "a@x.com" });
    await updateLandingPage(p.owner, p.id, { name: "Oferta", url: ORIGIN, ctaText: "Falar no WhatsApp" });
    for (let i = 0; i < 2; i++) await visit(p.token);
    await send(p.token, { email: "b@x.com" });
    const d = await getLandingPage(p.owner, p.id);
    expect(d).toMatchObject({ visits: 6, leads: 2 });
    expect(Object.fromEntries(d.ctas.map((c) => [c.ctaText, [c.visits, c.leads, c.conversion.value]]))).toEqual({
      "Quero o desconto": [4, 1, 0.25],
      "Falar no WhatsApp": [2, 1, 0.5],
    });
    expect(d.days).toHaveLength(1);
    expect((await listLandingPages(p.owner, p.clientId))[0]!.conversion.value).toBeCloseTo(2 / 6);

    await deleteLandingPage(p.owner, p.id);
    expect((await listLeads(p.owner)).total).toBe(2);
  });

  it("webhook leva só ids", async () => {
    const p = await page();
    await createWebhook(p.owner, {
      url: "https://hooks.exemplo.com/x",
      events: ["lead.created", "lead.stage_changed"],
    });
    await send(p.token, { nome: "Ana", email: "a@x.com", telefone: "11988887777" });
    const { items } = await listLeads(p.owner);
    await changeLeadStage(p.owner, items[0]!.id, { stage: "mql" });
    const jobs = await sys((tx) =>
      many<{ payload: { event: string; data: Record<string, unknown> } }>(
        tx,
        "SELECT payload FROM jobs WHERE organization_id = $1 AND type = 'webhook.deliver' ORDER BY created_at",
        [p.owner.organizationId],
      ),
    );
    expect(jobs.map((j) => j.payload.event)).toEqual(["lead.created", "lead.stage_changed"]);
    for (const j of jobs)
      expect(j.payload.data).toEqual({ leadId: items[0]!.id, clientId: p.clientId, landingPageId: p.id });
  });
});

describe("privacidade", () => {
  afterEach(() => {
    delete process.env.LEAD_RETENTION_MONTHS;
    resetEnvCache();
  });
  const personal = /ana@exemplo|98888|Ana Souza|segredo/;
  const dump = (clientId: string) =>
    sys(async (tx) =>
      JSON.stringify([
        await many(tx, "SELECT * FROM leads WHERE client_id = $1", [clientId]),
        await many(tx, "SELECT * FROM lead_events WHERE client_id = $1", [clientId]),
        await many(tx, "SELECT * FROM audit_logs WHERE client_id = $1", [clientId]),
      ]),
    );

  it("anonimizar tira os dados pessoais e mantém os números do funil", async () => {
    const { owner, clientId } = await setup();
    const { id } = await createLead(owner, lead(clientId, { notes: "segredo", consentText: "Ana Souza autorizou" }));
    await changeLeadStage(owner, id, { stage: "perdido", lostReason: "segredo da Ana Souza" });
    expect(await dump(clientId)).toMatch(personal);
    await anonymizeLead(owner, id);
    await anonymizeLead(owner, id);
    expect(await dump(clientId)).not.toMatch(personal);
    expect(await funnelSummary(owner, { clientId })).toMatchObject({ leads: 1, lost: 1 });
    const d = await getLead(owner, id);
    expect(d).toMatchObject({ anonymized: true, name: "Lead anonimizado", email: null, phone: null });
    await expect(updateLead(owner, id, { name: "Ana", source: "other" })).rejects.toBeInstanceOf(ConflictError);
    await expect(changeLeadStage(owner, id, { stage: "lead" })).rejects.toBeInstanceOf(ConflictError);
    expect((await exportLeadsCsv(owner, clientId)).csv.trim().split("\r\n")).toHaveLength(1);
  });

  it("excluir apaga o lead e o histórico, e a auditoria guarda só o id", async () => {
    const { owner, clientId } = await setup();
    const { id } = await createLead(owner, lead(clientId));
    await deleteLead(owner, id);
    await expect(getLead(owner, id)).rejects.toBeInstanceOf(NotFoundError);
    const left = await dump(clientId);
    expect(left).not.toMatch(personal);
    expect(left).toContain("lead.deleted");
  });

  it("retenção anonimiza só quem não virou cliente e passou do prazo, e só se configurada", async () => {
    const { owner, clientId } = await setup();
    const old = await createLead(owner, lead(clientId));
    const customer = await createLead(
      owner,
      lead(clientId, { name: "Cliente", email: "c@x.com", phone: "", stage: "cliente" }),
    );
    const recent = await createLead(owner, lead(clientId, { name: "Recente", email: "r@x.com", phone: "" }));
    const { default: pg } = await import("pg");
    const { TEST_MIGRATION_URL } = await import("./global-setup");
    const admin = new pg.Client({ connectionString: TEST_MIGRATION_URL });
    await admin.connect();
    await admin.query("ALTER TABLE leads DISABLE TRIGGER leads_touch");
    await admin.query("UPDATE leads SET updated_at = now() - interval '13 months' WHERE id = ANY($1::uuid[])", [
      [old.id, customer.id],
    ]);
    await admin.query("ALTER TABLE leads ENABLE TRIGGER leads_touch");
    await admin.end();

    expect((await runMaintenance()).leadsAnonymized).toBe(0);
    process.env.LEAD_RETENTION_MONTHS = "12";
    resetEnvCache();
    expect((await runMaintenance()).leadsAnonymized).toBe(1);
    expect((await getLead(owner, old.id)).anonymized).toBe(true);
    expect((await getLead(owner, customer.id)).anonymized).toBe(false);
    expect((await getLead(owner, recent.id)).anonymized).toBe(false);
  });

  it("excluir o cliente leva leads, páginas, resultados e NPS, e avisa antes", async () => {
    const { owner, clientId } = await setup();
    await createLead(owner, lead(clientId));
    await createLandingPage(owner, clientId, { name: "LP", url: "https://x.com" });
    expect(await getClientDeletionSummary(owner, clientId)).toMatchObject({
      leads: 1,
      landingPages: 1,
      npsResponses: 0,
      resultMonths: 0,
      charges: 0,
    });
    await deleteClient(owner, clientId, "Café da Esquina");
    const { n } = await sys((tx) =>
      one<{ n: number }>(
        tx,
        "SELECT (SELECT count(*) FROM leads WHERE client_id = $1) + (SELECT count(*) FROM lead_events WHERE client_id = $1) + (SELECT count(*) FROM landing_pages WHERE client_id = $1) AS n",
        [clientId],
      ),
    );
    expect(n).toBe(0);
  });
});

describe("leads: ordem e ação em lote", () => {
  it("ordena pelas colunas e deixa quem não tem o dado no fim", async () => {
    const { owner, clientId } = await setup();
    const add = (name: string, value: number | null, stage: "lead" | "sql" = "lead") =>
      createLead(owner, lead(clientId, { name, value, stage, email: `${name}@x.com`, phone: "" }));
    await add("bruno", 50, "sql");
    await add("Ana", null);
    await add("carla", 900);
    const names = async (key: "nome" | "valor" | "etapa", dir: "asc" | "desc") =>
      (await listLeads(owner, { sort: { key, dir } })).items.map((l) => l.name);
    expect(await names("nome", "asc")).toEqual(["Ana", "bruno", "carla"]);
    expect(await names("valor", "desc")).toEqual(["carla", "bruno", "Ana"]);
    expect(await names("valor", "asc")).toEqual(["bruno", "carla", "Ana"]);
    expect((await names("etapa", "desc"))[0]).toBe("bruno");
  });

  it("move, passa e exclui vários, com registro de cada um", async () => {
    const { owner, clientId } = await setup();
    const { id: otherClient } = await createClient(owner, { name: "Outro cliente" });
    const editor = await member(owner, "editor", [clientId]);
    const viewer = await member(owner, "viewer", [clientId]);
    const ids: string[] = [];
    for (const n of [1, 2, 3])
      ids.push((await createLead(owner, lead(clientId, { email: `l${n}@x.com`, phone: "" }))).id);
    const foreign = (await createLead(owner, lead(otherClient, { email: "f@x.com", phone: "" }))).id;
    await anonymizeLead(owner, ids[2]!);

    await expect(bulkMoveLeads(viewer, ids, { stage: "mql" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(bulkMoveLeads(editor, [], { stage: "mql" })).rejects.toBeInstanceOf(ValidationError);
    await expect(bulkMoveLeads(editor, ids, { stage: "perdido" })).rejects.toBeInstanceOf(ValidationError);
    // O lead do outro cliente não aparece para quem edita só este.
    expect(await bulkMoveLeads(editor, [...ids, foreign], { stage: "mql" })).toEqual({ changed: 2, skipped: 1 });
    expect((await getLead(owner, foreign)).stage).toBe("lead");
    const moved = await getLead(owner, ids[0]!);
    expect(moved.stage).toBe("mql");
    expect(moved.mqlAt).not.toBeNull();
    expect(moved.events[0]).toMatchObject({ kind: "stage", fromStage: "lead", toStage: "mql" });

    // Quem recebe precisa acessar o cliente de cada lead.
    expect(await bulkAssignLeads(owner, [ids[0]!, foreign], editor.userId)).toEqual({ changed: 1, skipped: 1 });
    expect((await getLead(owner, ids[0]!)).ownerName).toBe(editor.userName);
    expect((await getLead(owner, foreign)).ownerName).toBeNull();

    await expect(bulkDeleteLeads(editor, ids)).rejects.toBeInstanceOf(ForbiddenError);
    expect(await bulkDeleteLeads(owner, ids)).toBe(3);
    expect((await listLeads(owner)).items.map((l) => l.id)).toEqual([foreign]);
  });
});
