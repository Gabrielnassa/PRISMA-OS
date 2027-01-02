import { describe, expect, it } from "vitest";
import { many, systemCtx, userCtx, withTx } from "../../src/server/db";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../../src/server/errors";
import { createClient } from "../../src/server/services/clients";
import {
  addCharge,
  addExpense,
  changeCharge,
  getFinanceMonth,
  listContracts,
  overdueCount,
  removeExpense,
  runFinance,
  saveContract,
  saveUsdRate,
} from "../../src/server/services/finance";
import { listInbox } from "../../src/server/services/inbox";
import { addMember, giveAccess, newOrg } from "./helpers";

const NOW = new Date("2027-01-05T15:00:00Z");
const contract = { monthlyFee: "2.500,00", dueDay: 10, startsOn: "2026-12-01", endsOn: "", notes: "" };

async function setup() {
  const { owner } = await newOrg();
  const { id: clientId } = await createClient(owner, { name: "Clínica Aurora" });
  return { owner, clientId };
}

describe("financeiro", () => {
  it("cria as mensalidades pelo contrato, sem repetir, e respeita paga e cancelada", async () => {
    const { owner, clientId } = await setup();
    await saveContract(owner, clientId, contract, NOW);
    await runFinance(NOW);
    const jan = await getFinanceMonth(owner, "2027-01", NOW);
    expect(jan.charges).toMatchObject([
      { description: "Mensalidade de 01/2027", amount: 2500, dueOn: "2027-01-10", state: "aberta" },
    ]);
    expect((await getFinanceMonth(owner, "2027-02", NOW)).charges).toHaveLength(1);

    await changeCharge(owner, jan.charges[0]!.id, "pagar", { paidOn: "2027-01-04" }, NOW);
    await expect(changeCharge(owner, jan.charges[0]!.id, "pagar", {}, NOW)).rejects.toThrow(ConflictError);
    await saveContract(owner, clientId, { ...contract, monthlyFee: "3000", dueDay: 31 }, NOW);
    const paid = await getFinanceMonth(owner, "2027-01", NOW);
    expect(paid.charges).toMatchObject([{ amount: 2500, dueOn: "2027-01-10", paidOn: "2027-01-04", state: "paga" }]);
    expect(paid.totals).toMatchObject({ revenue: 2500, received: 2500, open: 0, overdue: 0 });
    const feb = await getFinanceMonth(owner, "2027-02", NOW);
    expect(feb.charges).toMatchObject([{ amount: 3000, dueOn: "2027-02-28" }]);

    await changeCharge(owner, feb.charges[0]!.id, "cancelar", {}, NOW);
    await runFinance(NOW);
    const after = await getFinanceMonth(owner, "2027-02", NOW);
    expect(after.charges).toMatchObject([{ state: "cancelada" }]);
    expect(after.totals.revenue).toBe(0);
    await changeCharge(owner, feb.charges[0]!.id, "reabrir", {}, NOW);
    expect((await getFinanceMonth(owner, "2027-02", NOW)).totals.revenue).toBe(3000);
  });

  it("para no fim do contrato e não cobra cliente arquivado", async () => {
    const { owner, clientId } = await setup();
    await saveContract(owner, clientId, { ...contract, endsOn: "2027-01-31" }, NOW);
    expect((await getFinanceMonth(owner, "2027-02", NOW)).charges).toHaveLength(0);
    const other = await createClient(owner, { name: "Outro" });
    await saveContract(owner, other.id, contract, NOW);
    await withTx(systemCtx("teste"), (tx) =>
      tx.query("UPDATE clients SET status = 'archived' WHERE id = $1", [other.id]),
    );
    await runFinance(new Date("2027-02-05T15:00:00Z"));
    expect((await getFinanceMonth(owner, "2027-03", NOW)).charges).toHaveLength(0);
  });

  it("soma despesas e IA na margem; tirar uma despesa mensal não muda o passado", async () => {
    const { owner, clientId } = await setup();
    await saveContract(owner, clientId, contract, NOW);
    await addExpense(owner, {
      clientId,
      description: "Editor de vídeo",
      amount: "500",
      month: "2027-01",
      monthly: true,
    });
    await addExpense(owner, { description: "Internet", amount: "120,50", month: "2027-01" });
    await withTx(systemCtx("teste"), (tx) =>
      tx.query(
        `INSERT INTO ai_runs (organization_id, client_id, provider, model, skill_id, skill_version, status, cost_usd, is_demo, created_at)
         VALUES ($1, $2, 'anthropic', 'm', 'copywriter', '1', 'succeeded', 10, false, '2027-01-03'),
                ($1, $2, 'anthropic', 'm', 'copywriter', '1', 'succeeded', 99, true, '2027-01-03')`,
        [owner.organizationId, clientId],
      ),
    );
    const before = await getFinanceMonth(owner, "2027-01", NOW);
    expect(before.totals).toMatchObject({ expenses: 620.5, aiUsd: 10, aiBrl: null });
    await expect(saveUsdRate(owner, "540")).rejects.toThrow(ValidationError);
    await saveUsdRate(owner, "5,40");
    const jan = await getFinanceMonth(owner, "2027-01", NOW);
    expect(jan.clients).toEqual([
      { clientId, clientName: "Clínica Aurora", revenue: 2500, expenses: 500, aiUsd: 10, aiBrl: 54 },
    ]);

    const feb = await getFinanceMonth(owner, "2027-02", NOW);
    expect(feb.expenses).toMatchObject([{ description: "Editor de vídeo", monthly: true }]);
    await removeExpense(owner, feb.expenses[0]!.id, "2027-02");
    expect((await getFinanceMonth(owner, "2027-02", NOW)).expenses).toHaveLength(0);
    expect((await getFinanceMonth(owner, "2027-01", NOW)).totals.expenses).toBe(620.5);
  });

  it("avisa uma vez antes de vencer e uma vez depois, só a administração", async () => {
    const { owner, clientId } = await setup();
    const editor = await addMember(owner, "editor");
    await giveAccess(owner, editor, clientId);
    await saveContract(owner, clientId, contract, NOW);
    const count = async () =>
      (await listInbox(owner)).items.filter((n) => n.kind === "finance.due").map((n) => n.title);
    await runFinance(NOW);
    expect(await count()).toEqual([]);
    const soon = new Date("2027-01-07T15:00:00Z");
    await runFinance(soon);
    await runFinance(soon);
    expect(await count()).toEqual(["1 cobrança vence em até 3 dias"]);
    const late = new Date("2027-01-11T15:00:00Z");
    expect(await overdueCount(owner, soon)).toBe(0);
    expect(await overdueCount(owner, late)).toBe(1);
    await runFinance(late);
    await runFinance(late);
    expect((await count()).sort()).toEqual(["1 cobrança vence em até 3 dias", "1 cobrança venceu"]);
    expect((await listInbox(editor)).items.filter((n) => n.kind === "finance.due")).toHaveLength(0);
    // Em fevereiro, a de janeiro continua à vista.
    const feb = await getFinanceMonth(owner, "2027-02", late);
    expect(feb.overdueBefore).toMatchObject([{ dueOn: "2027-01-10", state: "vencida" }]);
    expect(feb.totals.overdue).toBe(2500);
  });

  it("lê o valor como foi escrito ou recusa; nunca adivinha", async () => {
    const { owner, clientId } = await setup();
    const add = (amount: string) =>
      addCharge(owner, { clientId, description: `Ensaio ${amount}`, amount, dueOn: "2027-01-20" });
    await add("2,500.00");
    await add("R$ 1.234,56");
    for (const bad of ["2,500", "abc50", "2x1500", "10e3", "0,004"])
      await expect(add(bad), bad).rejects.toThrow(ValidationError);
    const { charges } = await getFinanceMonth(owner, "2027-01", NOW);
    expect(charges.map((c) => c.amount).sort()).toEqual([1234.56, 2500]);
    await saveUsdRate(owner, "5,40");
    await expect(saveUsdRate(owner, "cinco e quarenta")).rejects.toThrow(ValidationError);
    expect((await getFinanceMonth(owner, "2027-01", NOW)).usdBrl).toBe(5.4);
    // Começou depois do dia de vencimento: a primeira cobrança é no mês seguinte.
    expect(await saveContract(owner, clientId, { ...contract, startsOn: "2027-01-15" }, NOW)).toEqual({
      firstDue: "2027-02-10",
      fee: 2500,
    });
  });

  it("recusa valores e datas impossíveis", async () => {
    const { owner, clientId } = await setup();
    await expect(saveContract(owner, clientId, { ...contract, monthlyFee: "0" }, NOW)).rejects.toThrow(ValidationError);
    await expect(saveContract(owner, clientId, { ...contract, endsOn: "2026-11-01" }, NOW)).rejects.toThrow(
      ValidationError,
    );
    const charge = { clientId, description: "Ensaio", amount: "800", dueOn: "2027-02-30" };
    await expect(addCharge(owner, charge)).rejects.toThrow(ValidationError);
    await addCharge(owner, { ...charge, dueOn: "2027-01-20" });
    const [c] = (await getFinanceMonth(owner, "2027-01", NOW)).charges;
    await expect(changeCharge(owner, c!.id, "pagar", { paidOn: "2027-01-06" }, NOW)).rejects.toThrow(ValidationError);
  });

  it("quem não administra não vê nem muda nada, nem direto no banco; outra agência também não", async () => {
    const { owner, clientId } = await setup();
    await saveContract(owner, clientId, contract, NOW);
    await addExpense(owner, { description: "Internet", amount: "100", month: "2027-01" });
    await saveUsdRate(owner, "5");
    const editor = await addMember(owner, "editor");
    await giveAccess(owner, editor, clientId);
    await expect(getFinanceMonth(editor, "2027-01", NOW)).rejects.toThrow(ForbiddenError);
    await expect(listContracts(editor)).rejects.toThrow(ForbiddenError);
    expect(await overdueCount(editor, new Date("2027-03-01T12:00:00Z"))).toBe(0);
    const { owner: stranger } = await newOrg("Outra");
    for (const who of [editor, stranger])
      for (const table of ["client_contracts", "client_charges", "agency_expenses", "finance_settings"])
        expect(await withTx(userCtx(who.userId), (tx) => many(tx, `SELECT 1 FROM ${table}`))).toHaveLength(0);
    const [charge] = (await getFinanceMonth(owner, "2027-01", NOW)).charges;
    await expect(changeCharge(stranger, charge!.id, "pagar", {}, NOW)).rejects.toThrow(NotFoundError);
    await expect(saveContract(stranger, clientId, contract, NOW)).rejects.toThrow();
  });
});
