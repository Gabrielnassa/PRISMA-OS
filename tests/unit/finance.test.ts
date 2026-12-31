import { describe, expect, it } from "vitest";
import { chargeState, contractDue, dueDate, marginPct } from "@/lib/finance";

describe("financeiro", () => {
  it("vencimento no dia 31 cai no último dia dos meses curtos", () => {
    expect(dueDate("2027-01", 31)).toBe("2027-01-31");
    expect(dueDate("2027-02", 31)).toBe("2027-02-28");
    expect(dueDate("2028-02", 30)).toBe("2028-02-29");
    expect(dueDate("2027-04", 5)).toBe("2027-04-05");
  });

  it("só cobra os vencimentos dentro do contrato", () => {
    const c = { dueDay: 10, startsOn: "2027-01-15", endsOn: "2027-03-10" };
    expect(contractDue(c, "2027-01")).toBeNull();
    expect(contractDue(c, "2027-02")).toBe("2027-02-10");
    expect(contractDue(c, "2027-03")).toBe("2027-03-10");
    expect(contractDue(c, "2027-04")).toBeNull();
  });

  it("situação da cobrança", () => {
    const base = { dueOn: "2027-01-10", paidOn: null, cancelled: false };
    expect(chargeState(base, "2027-01-09")).toBe("aberta");
    expect(chargeState(base, "2027-01-10")).toBe("hoje");
    expect(chargeState(base, "2027-01-11")).toBe("vencida");
    expect(chargeState({ ...base, paidOn: "2027-01-12" }, "2027-01-20")).toBe("paga");
    expect(chargeState({ ...base, cancelled: true }, "2027-01-20")).toBe("cancelada");
  });

  it("margem", () => {
    expect(marginPct(1000, 250)).toBe(75);
    expect(marginPct(1000, 1500)).toBe(-50);
    expect(marginPct(0, 100)).toBeNull();
  });
});
