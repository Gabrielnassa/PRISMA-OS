import { describe, expect, it } from "vitest";
import { many, systemCtx, userCtx, withTx } from "../../src/server/db";
import { ConflictError, ForbiddenError, NotFoundError, RateLimitError, ValidationError } from "../../src/server/errors";
import { createClient } from "../../src/server/services/clients";
import { deleteClient, getClientDeletionSummary } from "../../src/server/services/deletion";
import { currentMonth, shiftMonth } from "../../src/server/services/editorial";
import { createLead } from "../../src/server/services/leads";
import {
  answerNps,
  closeNpsSurvey,
  createNpsSurvey,
  deleteNpsResponse,
  getNpsResults,
  getPublicNps,
  listNpsSurveys,
  NPS_LIMITS,
} from "../../src/server/services/nps";
import {
  getClientResults,
  getOrganizationResults,
  MONTHLY_FIELDS,
  saveMonthlyNumbers,
  type MonthlyNumbers,
} from "../../src/server/services/results";
import { updateMember } from "../../src/server/services/users";
import { addMember, newOrg } from "./helpers";

const NOW = currentMonth();
const LAST = shiftMonth(NOW, -1);
const EMPTY = Object.fromEntries(MONTHLY_FIELDS.map((f) => [f, null])) as MonthlyNumbers;
const FULL: MonthlyNumbers = {
  adSpend: 1_000,
  adRevenue: 4_000,
  revenue: 10_000,
  grossMarginPct: 50,
  teamCost: 500,
  toolsCost: 100,
  agencyFee: 300,
  salesCost: 100,
  newCustomers: 4,
  activeCustomersStart: 20,
  cancelledCustomers: 2,
  mrr: 2_200,
};

async function setup() {
  const { owner } = await newOrg();
  const { id: clientId } = await createClient(owner, { name: "Studio Arco" });
  return { owner, clientId };
}

describe("resultados do mês", () => {
  it("calcula com os números digitados, os leads e o NPS, e compara com o mês anterior", async () => {
    const { owner, clientId } = await setup();
    await saveMonthlyNumbers(owner, clientId, LAST, { ...FULL, newCustomers: 2 });
    await saveMonthlyNumbers(owner, clientId, NOW, FULL);
    await createLead(owner, { clientId, name: "A", source: "meta_ads", stage: "cliente", value: 300 });
    await createLead(owner, { clientId, name: "B", source: "referral" });

    const r = await getClientResults(owner, clientId, { months: 3 });
    expect(r.months.map((m) => m.month)).toEqual([shiftMonth(NOW, -2), LAST, NOW]);
    const m = r.months.at(-1)!;
    expect(m.metrics.roi.value).toBeCloseTo(1.5); // (5000-2000)/2000
    expect(m.metrics.roas.value).toBe(4);
    expect(m.metrics.cac).toMatchObject({ value: 500, change: { kind: "relative", delta: -0.5, direction: "better" } });
    expect(m.metrics.ltv.value).toBeCloseTo(500); // 100 × 0,5 ÷ 0,1
    expect(m.metrics.ltv_cac.value).toBeCloseTo(1);
    expect(m.metrics.arr.value).toBe(26_400);
    expect(m.metrics.cpl.value).toBe(1_000); // só o lead de anúncio
    expect(m.metrics.conv_total.value).toBe(0.5);
    expect(m.metrics.nps).toMatchObject({ value: null, reason: "Nenhuma resposta no período." });
    expect(m).toMatchObject({ leads: 2, crm: { won: 1, value: 300 }, adSpend: { amount: 1_000, source: "manual" } });
    // Período: 4000 de custo ÷ 6 clientes, só com os dois meses preenchidos.
    expect(r.period.cac.value).toBeCloseTo(4_000 / 6);
    expect(r.period.cac).toMatchObject({ used: 2, total: 3 });
  });

  it("campo vazio não é zero: a métrica fica em branco e diz o que falta", async () => {
    const { owner, clientId } = await setup();
    await saveMonthlyNumbers(owner, clientId, NOW, { ...FULL, toolsCost: null, grossMarginPct: null });
    const m = (await getClientResults(owner, clientId, { months: 1 })).months[0]!.metrics;
    expect(m.cac).toMatchObject({ value: null, missing: ["toolsCost"], change: null });
    expect(m.roi.missing).toEqual(["grossMarginPct", "toolsCost"]);
    expect(m.roas.value).toBe(4);
    await saveMonthlyNumbers(owner, clientId, NOW, EMPTY);
    expect((await getClientResults(owner, clientId, { months: 1 })).months[0]!.metrics.roas.value).toBeNull();
  });

  it("recusa mês futuro, valores negativos e números que não fecham", async () => {
    const { owner, clientId } = await setup();
    for (const month of [shiftMonth(NOW, 1), "2026-13", "1999-12", ""])
      await expect(saveMonthlyNumbers(owner, clientId, month, FULL)).rejects.toBeInstanceOf(ValidationError);
    for (const [field, bad] of [
      ["adSpend", { adSpend: -1 }],
      ["grossMarginPct", { grossMarginPct: 101 }],
      ["newCustomers", { newCustomers: 1.5 }],
      ["cancelledCustomers", { cancelledCustomers: 21 }],
      ["adRevenue", { adRevenue: 10_001 }],
      ["mrr", { mrr: Number.NaN }],
    ] as const)
      await expect(saveMonthlyNumbers(owner, clientId, NOW, { ...FULL, ...bad })).rejects.toMatchObject({
        fieldErrors: { [field]: expect.any(String) },
      });
  });

  it("carteira: soma e depois divide, sem misturar MRR de clientes diferentes", async () => {
    const { owner, clientId } = await setup();
    const { id: b } = await createClient(owner, { name: "Zeta" });
    await createClient(owner, { name: "Sem números" });
    await saveMonthlyNumbers(owner, clientId, NOW, FULL); // ROAS 4 com 1000
    await saveMonthlyNumbers(owner, b, NOW, { ...EMPTY, adSpend: 3_000, adRevenue: 3_000 }); // ROAS 1 com 3000
    const r = await getOrganizationResults(owner, { months: 2 });
    expect(r.clients.map((c) => [c.name, c.metrics.roas.value, c.missing])).toEqual([
      ["Sem números", null, 12],
      ["Studio Arco", 4, 0],
      ["Zeta", 1, 10],
    ]);
    const total = r.portfolio.at(-1)!.metrics;
    expect(total.roas).toMatchObject({ value: 1.75, used: 2, total: 3 });
    expect(total.mrr.value).toBeNull();
  });

  it("isolamento e permissões", async () => {
    const { owner, clientId } = await setup();
    await saveMonthlyNumbers(owner, clientId, NOW, FULL);
    const { url } = await createNpsSurvey(owner, { clientId, title: "NPS", kind: "single" });
    await answerNps(url.split("/").pop()!, { score: 9 }, { id: "v", ip: null });
    const other = await newOrg("Outra");
    const { id: otherClient } = await createClient(owner, { name: "Outro" });
    const outsider = await addMember(owner, "editor");
    await updateMember(owner, outsider.userId, { role: "editor", isActive: true, clientIds: [otherClient] });
    for (const who of [other.owner, outsider]) {
      await expect(getClientResults(who, clientId)).rejects.toBeInstanceOf(NotFoundError);
      await expect(saveMonthlyNumbers(who, clientId, NOW, FULL)).rejects.toBeInstanceOf(NotFoundError);
      expect((await getOrganizationResults(who)).clients.map((c) => c.clientId)).not.toContain(clientId);
      expect(await listNpsSurveys(who)).toEqual([]);
      expect((await getNpsResults(who)).responses).toBe(0);
      expect((await getNpsResults(who, { clientId })).responses).toBe(0);
      for (const table of ["client_monthly_results", "nps_surveys", "nps_responses"])
        expect(await withTx(userCtx(who.userId), (tx) => many(tx, `SELECT 1 FROM ${table}`)), table).toEqual([]);
    }
    for (const role of ["reviewer", "viewer"] as const) {
      const m = await addMember(owner, role);
      await updateMember(owner, m.userId, { role, isActive: true, clientIds: [clientId] });
      expect((await getClientResults(m, clientId, { months: 1 })).months[0]!.metrics.roas.value).toBe(4);
      await expect(saveMonthlyNumbers(m, clientId, NOW, FULL)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(createNpsSurvey(m, { clientId, title: "NPS", kind: "single" })).rejects.toBeInstanceOf(
        ForbiddenError,
      );
    }
  });
});

describe("pesquisa de NPS", () => {
  const tokenOf = (url: string) => url.split("/").pop()!;
  const visitor = (id: string, ip: string | null = null) => ({ id, ip });

  it("link de uma resposta aceita só uma, mesmo ao mesmo tempo", async () => {
    const { owner, clientId } = await setup();
    const { url } = await createNpsSurvey(owner, { clientId, title: "Maria", kind: "single" });
    const token = tokenOf(url);
    expect(url).toMatch(/^https:\/\/prisma\.teste\.example\/nps\/[A-Za-z0-9_-]{32}$/);
    expect(await getPublicNps(token, null)).toEqual({ clientName: "Studio Arco", kind: "single", answered: false });
    const r = await Promise.allSettled([
      answerNps(token, { score: 10, comment: "Ótimo" }, visitor("a")),
      answerNps(token, { score: 0 }, visitor("b")),
    ]);
    expect(r.map((x) => x.status).sort()).toEqual(["fulfilled", "rejected"]);
    await expect(answerNps(token, { score: 5 }, visitor("c"))).rejects.toBeInstanceOf(ConflictError);
    expect((await getPublicNps(token, "outra"))?.answered).toBe(true);
    const stored = await withTx(systemCtx("test"), (tx) =>
      many(tx, "SELECT * FROM nps_surveys WHERE client_id = $1", [clientId]),
    );
    expect(JSON.stringify(stored)).not.toContain(token);
  });

  it("link coletivo: uma por navegador, com promotores, neutros, detratores e comentários", async () => {
    const { owner, clientId } = await setup();
    const { url, id } = await createNpsSurvey(owner, { clientId, title: "Dezembro", kind: "collective" });
    const token = tokenOf(url);
    for (const [i, score] of [10, 9, 8, 3].entries())
      await answerNps(token, { score, comment: score === 3 ? "Demorou" : "" }, visitor(`v${i}`));
    await expect(answerNps(token, { score: 10 }, visitor("v0"))).rejects.toBeInstanceOf(ConflictError);
    for (const score of [null, -1, 11, 7.5])
      await expect(answerNps(token, { score }, visitor("novo"))).rejects.toBeInstanceOf(ValidationError);

    const r = await getNpsResults(owner, { surveyId: id });
    expect(r).toMatchObject({ promoters: 2, passives: 1, detractors: 1, responses: 4 });
    expect(r.nps.value).toBe(25);
    expect(r.answers.find((a) => a.score === 3)?.comment).toBe("Demorou");
    expect((await listNpsSurveys(owner, clientId))[0]).toMatchObject({ open: true, responses: 4 });
    expect((await getClientResults(owner, clientId, { months: 1 })).months[0]!.metrics.nps.value).toBe(25);

    await deleteNpsResponse(owner, r.answers.find((a) => a.score === 3)!.id);
    expect((await getNpsResults(owner, { clientId })).responses).toBe(3);

    await closeNpsSurvey(owner, id);
    expect(await getPublicNps(token, null)).toBeNull();
    await expect(answerNps(token, { score: 9 }, visitor("tarde"))).rejects.toBeInstanceOf(NotFoundError);
  });

  it("limite por endereço de rede e link vencido", async () => {
    const { owner, clientId } = await setup();
    const { url, id } = await createNpsSurvey(owner, { clientId, title: "Aberta", kind: "collective" });
    const token = tokenOf(url);
    const flood = async () => {
      // Duas janelas de uma hora no pior caso (virada da hora no meio do teste).
      for (let i = 0; i < NPS_LIMITS.perIpPerHour * 2 + 1; i++)
        await answerNps(token, { score: 0 }, visitor(`f${i}`, "203.0.113.7"));
    };
    await expect(flood()).rejects.toBeInstanceOf(RateLimitError);
    await answerNps(token, { score: 10 }, visitor("outra-rede", "203.0.113.8"));
    const buckets = await withTx(systemCtx("test"), (tx) => many(tx, "SELECT bucket FROM public_rate_limits"));
    expect(JSON.stringify(buckets)).not.toContain("203.0.113");

    await withTx(systemCtx("test"), (tx) =>
      tx.query("UPDATE nps_surveys SET expires_at = now() - interval '1 minute' WHERE id = $1", [id]),
    );
    expect(await getPublicNps(token, null)).toBeNull();
    expect(await getPublicNps("x", null)).toBeNull();
  });

  it("excluir o cliente apaga resultados e respostas", async () => {
    const { owner, clientId } = await setup();
    await saveMonthlyNumbers(owner, clientId, NOW, FULL);
    const { url } = await createNpsSurvey(owner, { clientId, title: "NPS", kind: "single" });
    await answerNps(tokenOf(url), { score: 9 }, visitor("a"));
    expect(await getClientDeletionSummary(owner, clientId)).toMatchObject({ npsResponses: 1, resultMonths: 1 });
    await deleteClient(owner, clientId, "Studio Arco");
    for (const table of ["client_monthly_results", "nps_surveys", "nps_responses"])
      expect(
        await withTx(systemCtx("test"), (tx) => many(tx, `SELECT 1 FROM ${table} WHERE client_id = $1`, [clientId])),
      ).toEqual([]);
  });
});
