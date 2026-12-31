import { describe, expect, it } from "vitest";
import { base32, currentStep, fromBase32, matchTotp, otpauthUri, totpAt } from "../../src/server/auth/totp";

// Segredo e tempos dos exemplos da RFC 6238 (SHA-1, últimos 6 dígitos).
const RFC = base32(Buffer.from("12345678901234567890"));

describe("código do aplicativo autenticador", () => {
  it("confere com os exemplos da RFC 6238", () => {
    for (const [seconds, code] of [
      [59, "287082"],
      [1111111109, "081804"],
      [1111111111, "050471"],
      [1234567890, "005924"],
      [2000000000, "279037"],
      [20000000000, "353130"],
    ] as const)
      expect(totpAt(RFC, currentStep(seconds * 1000))).toBe(code);
  });

  it("base32 vai e volta", () => {
    for (const n of [1, 5, 8, 20]) {
      const bytes = Buffer.from(Array.from({ length: n }, (_, i) => (i * 37 + 11) % 256));
      expect(fromBase32(base32(bytes))).toEqual(bytes);
    }
  });

  it("aceita um intervalo de diferença, recusa além disso e nunca repete", () => {
    const now = 1_800_000_000_000;
    const step = currentStep(now);
    expect(matchTotp(RFC, totpAt(RFC, step), 0, now)).toBe(step);
    expect(matchTotp(RFC, totpAt(RFC, step - 1), 0, now)).toBe(step - 1);
    expect(matchTotp(RFC, totpAt(RFC, step + 1), 0, now)).toBe(step + 1);
    expect(matchTotp(RFC, totpAt(RFC, step - 3), 0, now)).toBeNull();
    expect(matchTotp(RFC, totpAt(RFC, step), step, now)).toBeNull();
    expect(matchTotp(RFC, "12345", 0, now)).toBeNull();
  });

  it("monta o endereço que o aplicativo lê", () => {
    expect(otpauthUri("ABC", "ana@exemplo.com", "PRISMA OS")).toBe(
      "otpauth://totp/PRISMA%20OS%3Aana%40exemplo.com?secret=ABC&issuer=PRISMA%20OS&algorithm=SHA1&digits=6&period=30",
    );
  });
});
