import { describe, expect, it } from "vitest";
import { contractEnd, monthlyTotal, onceTotal, proposalState, validDocument } from "../../src/lib/proposal";

describe("proposta", () => {
  it("soma separado o que é mensal e o que é uma vez, sem erro de centavos", () => {
    const items = [
      { description: "a", amount: 0.1, monthly: true },
      { description: "b", amount: 0.2, monthly: true },
      { description: "c", amount: 1200, monthly: false },
    ];
    expect(monthlyTotal(items)).toBe(0.3);
    expect(onceTotal(items)).toBe(1200);
  });

  it("calcula o último dia do contrato", () => {
    expect(contractEnd("2027-01-15", 3)).toBe("2027-04-14");
    expect(contractEnd("2027-01-01", 12)).toBe("2027-12-31");
    expect(contractEnd("2027-01-31", 1)).toBe("2027-02-28");
    expect(contractEnd("2027-03-31", 1)).toBe("2027-04-30");
    expect(contractEnd("2028-02-29", 12)).toBe("2029-02-28");
  });

  it("confere os dígitos de CPF e CNPJ, inclusive o CNPJ com letras", () => {
    for (const ok of ["529.982.247-25", "11.222.333/0001-81", "12.ABC.345/01DE-35"])
      expect(validDocument(ok)).toBe(true);
    for (const bad of ["529.982.247-24", "111.111.111-11", "11.222.333/0001-80", "123", ""])
      expect(validDocument(bad)).toBe(false);
  });

  it("enviada e fora da validade aparece como vencida", () => {
    expect(proposalState({ status: "sent", validUntil: "2027-01-10" }, "2027-01-10")).toBe("sent");
    expect(proposalState({ status: "sent", validUntil: "2027-01-10" }, "2027-01-11")).toBe("expired");
    expect(proposalState({ status: "accepted", validUntil: "2027-01-10" }, "2027-02-01")).toBe("accepted");
  });
});
