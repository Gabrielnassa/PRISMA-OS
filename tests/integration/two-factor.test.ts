import { describe, expect, it } from "vitest";
import { completeLogin, login, operatorResetPassword, resolveSession } from "../../src/server/auth/service";
import { currentStep, totpAt } from "../../src/server/auth/totp";
import {
  beginTwoFactor,
  confirmTwoFactor,
  disableTwoFactor,
  renewRecoveryCodes,
  twoFactorStatus,
} from "../../src/server/auth/two-factor";
import type { AuthContext } from "../../src/server/auth/types";
import { many, systemCtx, withTx } from "../../src/server/db";
import { ForbiddenError, RateLimitError, UnauthenticatedError } from "../../src/server/errors";
import { clearMemberTwoFactor, listMembers } from "../../src/server/services/users";
import { addMember, newOrg, PASSWORD, signIn } from "./helpers";

const code = (secret: string, drift = 0) => totpAt(secret, currentStep() + drift);

/** Liga as duas etapas com o código do intervalo anterior, deixando o atual livre para o teste. */
async function turnOn(auth: AuthContext, password = PASSWORD) {
  const { secret } = await beginTwoFactor(auth, password);
  return { secret, recovery: await confirmTwoFactor(auth, code(secret, -1)) };
}

async function challengeFor(email: string, password = PASSWORD) {
  const r = await login({ email, password });
  if (!("challenge" in r)) throw new Error("deveria pedir o código");
  return r.challenge;
}

describe("login em duas etapas", () => {
  it("só liga com a senha e um código certo, e guarda o segredo selado", async () => {
    const { owner, email } = await newOrg();
    const other = await signIn(email, PASSWORD);
    await expect(beginTwoFactor(owner, "senha-errada-1")).rejects.toThrow("A senha não confere.");
    const { secret, uri } = await beginTwoFactor(owner, PASSWORD);
    expect(uri).toContain(secret);
    await expect(confirmTwoFactor(owner, "000000")).rejects.toThrow("Código incorreto");
    // Sem confirmar, o login segue só com a senha.
    expect("token" in (await login({ email, password: PASSWORD }))).toBe(true);

    const recovery = await confirmTwoFactor(owner, code(secret));
    expect(new Set(recovery).size).toBe(8);
    expect(recovery[0]).toMatch(/^[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}$/);
    expect(await resolveSession(other.token)).toBeNull();
    expect((await twoFactorStatus(owner)).recoveryLeft).toBe(8);

    const stored = await withTx(systemCtx("test"), (tx) =>
      many(tx, "SELECT * FROM user_two_factor WHERE user_id = $1", [owner.userId]),
    );
    expect(JSON.stringify(stored)).not.toContain(secret);
    expect(JSON.stringify(stored)).not.toContain(recovery[0]);
  });

  it("a senha sozinha não abre sessão; o código abre e não vale duas vezes", async () => {
    const { owner, email } = await newOrg();
    const { secret } = await turnOn(owner);
    const first = await challengeFor(email);
    expect(await resolveSession(first)).toBeNull();
    const now = code(secret);
    const session = await completeLogin({ challenge: first, code: ` ${now.slice(0, 3)} ${now.slice(3)} ` });
    expect((await resolveSession(session.token))?.email).toBe(email);
    // O mesmo pedido e o mesmo código já foram gastos.
    await expect(completeLogin({ challenge: first, code: code(secret, 1) })).rejects.toThrow("acabou");
    await expect(completeLogin({ challenge: await challengeFor(email), code: now })).rejects.toThrow("incorreto");
  });

  it("código de reserva entra uma vez só", async () => {
    const { owner, email } = await newOrg();
    const { recovery } = await turnOn(owner);
    const typed = recovery[0]!.toLowerCase().replaceAll("-", " ");
    await completeLogin({ challenge: await challengeFor(email), code: typed });
    expect((await twoFactorStatus(owner)).recoveryLeft).toBe(7);
    await expect(completeLogin({ challenge: await challengeFor(email), code: typed })).rejects.toBeInstanceOf(
      UnauthenticatedError,
    );
  });

  it("código errado conta no mesmo limite da senha errada, inclusive em paralelo", async () => {
    const { owner, email } = await newOrg();
    const { secret } = await turnOn(owner);
    const challenge = await challengeFor(email);
    const wrong = await Promise.allSettled(
      Array.from({ length: 9 }, () => completeLogin({ challenge, code: "AAAA-AAAA-AAAA" })),
    );
    const reasons = wrong.map((r) => (r.status === "rejected" ? r.reason : null));
    expect(reasons.filter((e) => e instanceof UnauthenticatedError)).toHaveLength(5);
    expect(reasons.filter((e) => e instanceof RateLimitError)).toHaveLength(4);
    await expect(completeLogin({ challenge, code: code(secret) })).rejects.toBeInstanceOf(RateLimitError);
    await expect(login({ email, password: PASSWORD })).rejects.toBeInstanceOf(RateLimitError);
  });

  it("o pedido vence e cai quando a senha muda", async () => {
    const { owner, email } = await newOrg();
    const { secret } = await turnOn(owner);
    const old = await challengeFor(email);
    await withTx(systemCtx("test"), (tx) =>
      tx.query("UPDATE login_challenges SET expires_at = now() - interval '1 second' WHERE user_id = $1", [
        owner.userId,
      ]),
    );
    await expect(completeLogin({ challenge: old, code: code(secret) })).rejects.toThrow("acabou");
    const pending = await challengeFor(email);
    await operatorResetPassword(email, "OutraSenha2026");
    await expect(completeLogin({ challenge: pending, code: code(secret) })).rejects.toThrow("acabou");
    // A senha nova pelo servidor não desliga as duas etapas; com a opção, desliga.
    expect(await challengeFor(email, "OutraSenha2026")).toBeTruthy();
    await operatorResetPassword(email, "OutraSenha2027", { clearTwoFactor: true });
    expect("token" in (await login({ email, password: "OutraSenha2027" }))).toBe(true);
  });

  it("trocar os códigos ou desligar exige senha e código", async () => {
    const { owner, email } = await newOrg();
    const { secret, recovery } = await turnOn(owner);
    await expect(disableTwoFactor(owner, { password: PASSWORD, code: "000000" })).rejects.toThrow("Código incorreto");
    await expect(disableTwoFactor(owner, { password: "errada-12345", code: code(secret) })).rejects.toThrow("senha");
    const renewed = await renewRecoveryCodes(owner, { password: PASSWORD, code: recovery[1]! });
    await expect(completeLogin({ challenge: await challengeFor(email), code: recovery[2]! })).rejects.toThrow();
    await disableTwoFactor(owner, { password: PASSWORD, code: renewed[0]! });
    expect("token" in (await login({ email, password: PASSWORD }))).toBe(true);
  });

  it("administrador desliga de quem perdeu o celular, nunca da conta principal", async () => {
    const { owner } = await newOrg();
    const admin = await addMember(owner, "admin");
    const editor = await addMember(owner, "editor");
    await withTx(systemCtx("test"), async (tx) => {
      for (const a of [owner, editor])
        await tx.query("INSERT INTO user_two_factor (user_id, secret_sealed, enabled_at) VALUES ($1, 'x', now())", [
          a.userId,
        ]);
      await tx.query("UPDATE organizations SET principal_user_id = $2 WHERE id = $1", [
        owner.organizationId,
        owner.userId,
      ]);
    });
    await expect(clearMemberTwoFactor(editor, admin.userId)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(clearMemberTwoFactor(admin, owner.userId)).rejects.toBeInstanceOf(ForbiddenError);
    await clearMemberTwoFactor(admin, editor.userId);
    const members = await listMembers(admin);
    expect(members.find((m) => m.userId === editor.userId)?.twoFactor).toBe(false);
    expect(members.find((m) => m.userId === owner.userId)?.twoFactor).toBe(true);
  });
});
