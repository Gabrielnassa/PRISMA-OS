import crypto from "node:crypto";
import { maybeOne, systemCtx, withTx } from "../db";
import { env } from "../env";
import { ConflictError, ForbiddenError, ValidationError } from "../errors";
import type { Role } from "../authz/permissions";
import { audit } from "../services/audit";
import { sendMailNow } from "../services/email";
import { hitRateLimit } from "../services/rate-limit";
import { hashPassword, validatePasswordStrength } from "./password";
import { hashEmail, hashToken, replacePassword } from "./service";

/**
 * Quem esqueceu a senha recupera pela tela de duas formas: link no e-mail
 * (pelo SMTP da agência) ou o código RECOVERY_CODE, que só quem controla o
 * servidor consegue definir. O link não desliga as duas etapas.
 */

const LINK_MINUTES = 60;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

const normalize = (email: string) => email.trim().toLowerCase().slice(0, 200);

/** Limite dos pedidos, igual para e-mail com e sem conta. */
export async function checkResetLimits(email: string, ip: string | null): Promise<void> {
  await hitRateLimit(`reset-ip:${ip ?? "sem-ip"}`, ip ? 10 : 60, 3600);
  await hitRateLimit(`reset-email:${hashEmail(normalize(email))}`, 3, 3600);
}

interface Candidate {
  user_id: string;
  name: string;
  organization_id: string;
  role: Role;
  is_principal: boolean;
  other_orgs: number;
  smtp_by: string;
  smtp_role: Role | null;
}

/**
 * O link passa pelo servidor de e-mail que alguém da agência configurou. Só
 * sai quando essa pessoa já poderia recuperar o acesso (mesma regra da tela
 * Equipe): senão, trocar o SMTP serviria para tomar a conta principal.
 */
function smtpIsTrusted(c: Candidate): boolean {
  if (c.smtp_by === c.user_id) return true;
  if (c.is_principal || c.other_orgs > 0) return false;
  return c.smtp_role === "owner" || (c.smtp_role === "admin" && c.role !== "owner");
}

/**
 * Envia o link, se a conta existir e o e-mail puder sair. Não informa o
 * resultado a quem pediu. Chamada depois da resposta, para o tempo também não revelar.
 */
export async function sendPasswordReset(emailInput: string): Promise<boolean> {
  const email = normalize(emailInput);
  const base = env().APP_URL?.replace(/\/+$/, "");
  if (!base) return false;
  const token = crypto.randomBytes(32).toString("base64url");
  const found = await withTx(systemCtx("auth.reset_request"), async (tx) => {
    const { rows } = await tx.query<Candidate>(
      `SELECT u.id AS user_id, u.name, m.organization_id, m.role, o.principal_user_id IS NOT DISTINCT FROM u.id AS is_principal,
              (SELECT count(*)::int - 1 FROM memberships x WHERE x.user_id = u.id) AS other_orgs,
              a.updated_by AS smtp_by, s.role AS smtp_role
       FROM users u
       JOIN memberships m ON m.user_id = u.id AND m.deactivated_at IS NULL
       JOIN organizations o ON o.id = m.organization_id
       JOIN integration_apps a ON a.organization_id = m.organization_id AND a.provider = 'smtp' AND a.secret_sealed IS NOT NULL
       LEFT JOIN memberships s ON s.organization_id = m.organization_id AND s.user_id = a.updated_by AND s.deactivated_at IS NULL
       WHERE u.email = $1 AND u.is_active AND a.updated_by IS NOT NULL
       ORDER BY m.created_at`,
      [email],
    );
    const c = rows.find(smtpIsTrusted);
    if (!c) return null;
    await tx.query("DELETE FROM password_resets WHERE user_id = $1 AND used_at IS NULL", [c.user_id]);
    await tx.query(
      "INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(mins => $3))",
      [hashToken(token), c.user_id, LINK_MINUTES],
    );
    await audit(
      tx,
      { type: "system", userId: c.user_id },
      {
        organizationId: c.organization_id,
        action: "user.password_reset_requested",
        entityType: "user",
        entityId: c.user_id,
      },
    );
    return c;
  });
  if (!found) return false;
  await sendMailNow(found.organization_id, {
    to: [email],
    subject: "Nova senha do PRISMA OS",
    text: [
      `Olá, ${found.name}.`,
      `Para criar uma senha nova, abra este endereço. Ele vale por 1 hora e funciona uma vez:\n${base}/recuperar/${token}`,
      "Se você não pediu, ignore este e-mail. A senha atual continua valendo.",
    ].join("\n\n"),
  });
  return true;
}

const LINK_INVALID = "Este link venceu ou já foi usado. Peça outro.";

/** O link ainda vale? Abrir a página não gasta o link. */
export async function resetLinkValid(token: string): Promise<boolean> {
  if (!TOKEN.test(token)) return false;
  return withTx(systemCtx("auth.reset_check"), async (tx) =>
    Boolean(
      await maybeOne(
        tx,
        "SELECT 1 FROM password_resets WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now()",
        [hashToken(token)],
      ),
    ),
  );
}

function checkNewPassword(password: string, again: string): void {
  const problem = validatePasswordStrength(password);
  if (problem) throw new ValidationError(problem, { password: problem });
  if (password !== again)
    throw new ValidationError("As senhas não conferem.", { passwordAgain: "Diferente da primeira." });
}

export async function finishPasswordReset(
  token: string,
  input: { password: string; passwordAgain: string },
  ip: string | null,
): Promise<void> {
  await hitRateLimit(`reset-finish:${ip ?? "sem-ip"}`, ip ? 30 : 200, 3600);
  if (!TOKEN.test(token)) throw new ValidationError(LINK_INVALID);
  checkNewPassword(input.password, input.passwordAgain);
  const passwordHash = await hashPassword(input.password);
  await withTx(systemCtx("auth.reset_finish"), async (tx) => {
    const row = await maybeOne<{ user_id: string }>(
      tx,
      "DELETE FROM password_resets WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING user_id",
      [hashToken(token)],
    );
    if (!row) throw new ValidationError(LINK_INVALID);
    const user = await maybeOne<{ id: string; email: string }>(
      tx,
      `SELECT id, email FROM users u WHERE id = $1 AND is_active
         AND EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = u.id AND m.deactivated_at IS NULL)`,
      [row.user_id],
    );
    if (!user) throw new ValidationError(LINK_INVALID);
    await replacePassword(tx, user, passwordHash, { action: "user.password_reset_by_email" });
  });
}

export const recoveryCodeReady = (): boolean => Boolean(env().RECOVERY_CODE);

const digest = (v: string) => crypto.createHash("sha256").update(v).digest();

/** Para quem não recebe o e-mail: o código definido na configuração do servidor, uma vez. */
export async function recoverWithServerCode(
  input: { email: string; code: string; password: string; passwordAgain: string; clearTwoFactor: boolean },
  ip: string | null,
): Promise<void> {
  const expected = env().RECOVERY_CODE;
  if (!expected) throw new ForbiddenError("O código de recuperação não está definido na configuração do servidor.");
  await hitRateLimit(`recovery-code:${ip ?? "sem-ip"}`, 10, 3600);
  await hitRateLimit("recovery-code", 50, 3600);
  if (!crypto.timingSafeEqual(digest(input.code.trim()), digest(expected)))
    throw new ValidationError("Código incorreto. Ele está em RECOVERY_CODE, na configuração do servidor.", {
      code: "Código incorreto.",
    });
  checkNewPassword(input.password, input.passwordAgain);
  const passwordHash = await hashPassword(input.password);
  await withTx(systemCtx("auth.recovery_code"), async (tx) => {
    const user = await maybeOne<{ id: string; email: string }>(tx, "SELECT id, email FROM users WHERE email = $1", [
      normalize(input.email),
    ]);
    if (!user) throw new ValidationError("Não há conta com este e-mail.", { email: "Confira o e-mail do login." });
    const spent = await tx.query(
      `INSERT INTO password_resets (token_hash, user_id, expires_at, used_at) VALUES ($1, $2, now(), now()) ON CONFLICT DO NOTHING`,
      [hashToken(`codigo:${expected}`), user.id],
    );
    if (!spent.rowCount)
      throw new ConflictError("Este código já foi usado. Defina outro RECOVERY_CODE no servidor e reinicie o site.");
    await replacePassword(tx, user, passwordHash, {
      action: "user.password_reset_by_operator",
      clearTwoFactor: input.clearTwoFactor,
    });
  });
}
