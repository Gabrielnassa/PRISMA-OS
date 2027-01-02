import { afterEach, describe, expect, it } from "vitest";
import { many, systemCtx, withTx } from "../../src/server/db";
import { resetEnvCache } from "../../src/server/env";
import {
  finishPasswordReset,
  recoverWithServerCode,
  recoveryCodeReady,
  resetLinkValid,
  sendPasswordReset,
} from "../../src/server/auth/recovery";
import { resolveSession } from "../../src/server/auth/service";
import type { AuthContext } from "../../src/server/auth/types";
import { saveSmtp, setMailSender, type MailMessage } from "../../src/server/services/email";
import {
  changeOwnEmail,
  changeOwnPassword,
  resetTemporaryPassword,
  updateMember,
} from "../../src/server/services/users";
import { listHistory } from "../../src/server/services/history";
import { getOrganization } from "../../src/server/services/organizations";
import { PASSWORD, addMember, newOrg, signIn, uniqueEmail } from "./helpers";

const NEW = "senha-nova-456";
const pair = { password: NEW, passwordAgain: NEW };
const sys = (sql: string, args: unknown[]) => withTx(systemCtx("teste"), (tx) => tx.query(sql, args));
const smtp = (auth: AuthContext) =>
  saveSmtp(auth, {
    host: "smtp.exemplo.com",
    port: 465,
    secure: true,
    user: "avisos@exemplo.com",
    from: "avisos@exemplo.com",
    password: "segredo",
  });

function inbox() {
  const sent: MailMessage[] = [];
  setMailSender(async (_cfg, msg) => void sent.push(msg));
  return { sent, token: () => /recuperar\/([\w-]{43})/.exec(sent.at(-1)!.text)![1]! };
}
const setCode = (code: string | undefined) => {
  if (code) process.env.RECOVERY_CODE = code;
  else delete process.env.RECOVERY_CODE;
  resetEnvCache();
};
afterEach(() => {
  setMailSender(undefined);
  setCode(undefined);
});

describe("recuperar a senha pelo e-mail", () => {
  it("o link troca a senha uma vez, encerra as sessões e mantém as duas etapas", async () => {
    const { owner, email } = await newOrg();
    const mail = inbox();
    expect(await sendPasswordReset(email)).toBe(false); // sem SMTP, nada sai
    await smtp(owner);
    const session = await signIn(email, PASSWORD);
    await sendPasswordReset(email);
    const old = mail.token();
    await sendPasswordReset(email.toUpperCase());
    const token = mail.token();
    expect(mail.sent.at(-1)!.to).toEqual([email]);
    expect(await resetLinkValid(old)).toBe(false); // vale só o último
    expect(await resetLinkValid(token)).toBe(true);

    await sys("INSERT INTO user_two_factor (user_id, secret_sealed, enabled_at) VALUES ($1, 'x', now())", [
      owner.userId,
    ]);
    await expect(finishPasswordReset(token, { password: NEW, passwordAgain: "outra" }, null)).rejects.toThrow(
      /não conferem/,
    );
    await expect(finishPasswordReset(token, { password: "curta", passwordAgain: "curta" }, null)).rejects.toThrow();
    await finishPasswordReset(token, pair, null);
    await expect(finishPasswordReset(token, pair, null)).rejects.toThrow(/já foi usado/);
    expect(await resolveSession(session.token)).toBeNull();
    await expect(signIn(email, NEW)).rejects.toThrow(/pede código/);
    await sys("DELETE FROM user_two_factor WHERE user_id = $1", [owner.userId]);
    await signIn(email, NEW);
    await expect(signIn(email, PASSWORD)).rejects.toThrow();
  });

  it("não guarda o link, vence em uma hora e ignora e-mail sem conta ou pessoa desativada", async () => {
    const { owner, email } = await newOrg();
    await smtp(owner);
    const mail = inbox();
    expect(await sendPasswordReset("ninguem@exemplo.com")).toBe(false);
    await sendPasswordReset(email);
    const token = mail.token();
    const stored = await withTx(systemCtx("teste"), (tx) =>
      many<{ row: string }>(tx, "SELECT r::text AS row FROM password_resets r WHERE user_id = $1", [owner.userId]),
    );
    expect(stored[0]!.row).not.toContain(token);
    await sys("UPDATE password_resets SET expires_at = now() - interval '1 minute' WHERE user_id = $1", [owner.userId]);
    expect(await resetLinkValid(token)).toBe(false);
    await expect(finishPasswordReset(token, pair, null)).rejects.toThrow(/venceu/);

    const editor = await addMember(owner, "editor");
    await sendPasswordReset(editor.email);
    const late = mail.token();
    await updateMember(owner, editor.userId, { role: "editor", isActive: false, clientIds: [] });
    await expect(finishPasswordReset(late, pair, null)).rejects.toThrow(/venceu/);
    expect(await sendPasswordReset(editor.email)).toBe(false);
  });

  it("trocar a senha ou o login cancela o link já enviado", async () => {
    const { owner } = await newOrg();
    await smtp(owner);
    const mail = inbox();
    const p = await addMember(owner, "editor");
    const link = async (email: string) => {
      expect(await sendPasswordReset(email)).toBe(true);
      const token = mail.token();
      expect(await resetLinkValid(token)).toBe(true);
      return token;
    };
    const first = await link(p.email);
    await resetTemporaryPassword(owner, p.userId);
    expect(await resetLinkValid(first)).toBe(false);
    const second = await link(owner.email);
    await changeOwnPassword(owner, { current: PASSWORD, next: NEW });
    expect(await resetLinkValid(second)).toBe(false);
    const third = await link(owner.email);
    await changeOwnEmail(owner, { email: uniqueEmail("novo"), password: NEW });
    expect(await resetLinkValid(third)).toBe(false);
  });

  it("quem troca o servidor de e-mail não toma a conta de quem está acima", async () => {
    const { owner, email } = await newOrg();
    const admin = await addMember(owner, "admin");
    const editor = await addMember(owner, "editor");
    const mail = inbox();
    await smtp(admin);
    expect(await sendPasswordReset(email)).toBe(false);
    expect(mail.sent).toEqual([]);
    expect(await sendPasswordReset(editor.email)).toBe(true);
    expect(await sendPasswordReset(admin.email)).toBe(true);
  });
});

describe("recuperar a senha pelo código do servidor", () => {
  it("exige código longo, vale uma vez e desliga as duas etapas quando pedido", async () => {
    const { owner, email } = await newOrg();
    const input = { email, code: "x", ...pair, clearTwoFactor: true };
    await expect(recoverWithServerCode(input, null)).rejects.toThrow(/não está definido/);
    setCode("curto");
    expect(recoveryCodeReady()).toBe(false);
    const code = `codigo-${crypto.randomUUID()}`;
    setCode(code);
    await sys("INSERT INTO user_two_factor (user_id, secret_sealed, enabled_at) VALUES ($1, 'x', now())", [
      owner.userId,
    ]);
    await expect(recoverWithServerCode(input, null)).rejects.toThrow(/incorreto/);
    await expect(recoverWithServerCode({ ...input, code, email: "nao@existe.com" }, null)).rejects.toThrow(
      /Não há conta/,
    );
    await recoverWithServerCode({ ...input, code }, null);
    await signIn(email, NEW);
    await expect(recoverWithServerCode({ ...input, code }, null)).rejects.toThrow(/já foi usado/);
  });
});

describe("atividade da equipe", () => {
  it("numa agência nova, ninguém vê a atividade dos outros", async () => {
    const { owner } = await newOrg();
    expect(owner.isPrincipal).toBe(false);
    await expect(listHistory(owner)).rejects.toThrow();
    expect((await getOrganization(owner)).hasPrincipal).toBe(false);
  });
});
