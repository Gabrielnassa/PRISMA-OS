import crypto from "node:crypto";
import { env } from "../env";
import { maybeOne, one, systemCtx, withTx, type Tx } from "../db";
import { isRole } from "../authz/permissions";
import { RateLimitError, UnauthenticatedError, ValidationError } from "../errors";
import { audit } from "../services/audit";
import { getDummyHash, hashPassword, validatePasswordStrength, verifyPassword } from "./password";
import { twoFactorEnabled, spendSecondFactor } from "./two-factor";
import type { AuthContext } from "./types";

export const SESSION_COOKIE = "prisma_session";
/** Entre a senha e o código, para quem usa as duas etapas. */
export const CHALLENGE_COOKIE = "prisma_login";
const CHALLENGE_MINUTES = 10;
const FAILED_LOGIN_LIMIT = 5;
const IP_LOGIN_LIMIT = 30;
/** Requisições sem IP confiável compartilham um único balde, com limite maior. */
const UNKNOWN_IP_LOGIN_LIMIT = 100;
const LOGIN_WINDOW_MINUTES = 15;
const TEMP_PASSWORD_DAYS = 7;
const TOUCH_INTERVAL_MS = 5 * 60 * 1000;

export function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function hashEmail(email: string): string {
  return crypto.createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

export interface LoginInput {
  email: string;
  password: string;
  ip?: string | null;
  userAgent?: string | null;
}

export interface LoginResult {
  token: string;
  expiresAt: Date;
  userId: string;
}

/** A senha está certa, falta o código do aplicativo. */
export interface LoginChallenge {
  challenge: string;
  expiresAt: Date;
}

interface Client {
  ip?: string | null;
  userAgent?: string | null;
}

/** Limites por e-mail e por IP. O código errado conta igual à senha errada. */
async function assertAttemptsLeft(tx: Tx, emailHash: string, ip: string | null) {
  // Serializa tentativas do mesmo e-mail: requisições paralelas não escapam do limite.
  await tx.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`login:${emailHash}`]);
  const limits = await one<{ by_email: number; by_ip: number }>(
    tx,
    `SELECT
       count(*) FILTER (WHERE email_hash = $1 AND NOT success)::int AS by_email,
       count(*) FILTER (WHERE ip IS NOT DISTINCT FROM $2::text AND NOT success)::int AS by_ip
     FROM login_attempts
     WHERE created_at > now() - make_interval(mins => $3)`,
    [emailHash, ip, LOGIN_WINDOW_MINUTES],
  );
  if (limits.by_email >= FAILED_LOGIN_LIMIT || limits.by_ip >= (ip ? IP_LOGIN_LIMIT : UNKNOWN_IP_LOGIN_LIMIT))
    throw new RateLimitError();
}

const recordAttempt = (tx: Tx, emailHash: string, ip: string | null, success: boolean) =>
  tx.query("INSERT INTO login_attempts (email_hash, ip, success) VALUES ($1, $2, $3)", [emailHash, ip, success]);

const activeMembership = (tx: Tx, userId: string) =>
  maybeOne<{ organization_id: string }>(
    tx,
    `SELECT organization_id FROM memberships WHERE user_id = $1 AND deactivated_at IS NULL ORDER BY created_at LIMIT 1`,
    [userId],
  );

async function openSession(tx: Tx, userId: string, organizationId: string, client: Client): Promise<LoginResult> {
  const token = crypto.randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + env().SESSION_TTL_HOURS * 3600 * 1000);
  const session = await one<{ id: string }>(
    tx,
    `INSERT INTO sessions (user_id, organization_id, token_hash, ip, user_agent, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [userId, organizationId, hashToken(token), client.ip ?? null, (client.userAgent ?? "").slice(0, 400), expiresAt],
  );
  await tx.query("UPDATE users SET last_login_at = now() WHERE id = $1", [userId]);
  await tx.query("UPDATE memberships SET last_access_at = now() WHERE user_id = $1 AND organization_id = $2", [
    userId,
    organizationId,
  ]);
  await audit(
    tx,
    { type: "system", userId },
    { organizationId, action: "auth.login", entityType: "session", entityId: session.id, ip: client.ip ?? null },
  );
  return { token, expiresAt, userId };
}

/**
 * Autentica com e-mail e senha, aplica limite de tentativas e cria a sessão ou,
 * para quem usa as duas etapas, o pedido do código. Mensagens de erro não
 * revelam se o e-mail existe.
 */
export async function login(input: LoginInput): Promise<LoginResult | LoginChallenge> {
  const email = input.email.trim().toLowerCase();
  if (!email || !input.password) throw new ValidationError("Informe e-mail e senha.");
  const emailHash = hashEmail(email);
  const ip = input.ip ?? null;

  type Outcome = { ok: true; result: LoginResult | LoginChallenge } | { ok: false; message?: string };
  const res = await withTx(systemCtx("auth.login"), async (tx): Promise<Outcome> => {
    await assertAttemptsLeft(tx, emailHash, ip);
    const user = await maybeOne<{
      id: string;
      password_hash: string;
      is_active: boolean;
      must_change_password: boolean;
      temp_expired: boolean;
    }>(
      tx,
      `SELECT id, password_hash, is_active, must_change_password,
              (must_change_password AND password_set_at < now() - make_interval(days => $2)) AS temp_expired
       FROM users WHERE email = $1`,
      [email, TEMP_PASSWORD_DAYS],
    );
    // A senha temporária costuma vir colada de uma mensagem, com espaço sobrando.
    const typed = user?.must_change_password ? input.password.trim() : input.password;
    const ok = await verifyPassword(typed, user?.password_hash ?? (await getDummyHash()));
    const membership = user && ok ? await activeMembership(tx, user.id) : null;
    const success = Boolean(user && user.is_active && ok && membership && !user.temp_expired);
    // A tentativa é registrada mesmo quando falha: não lançamos dentro da transação para o commit acontecer.
    await recordAttempt(tx, emailHash, ip, success);
    if (!success || !user || !membership) {
      return user?.temp_expired && ok
        ? { ok: false, message: "Senha temporária expirada. Peça ao administrador um novo acesso." }
        : { ok: false };
    }
    if (!(await twoFactorEnabled(tx, user.id)))
      return { ok: true, result: await openSession(tx, user.id, membership.organization_id, input) };
    const challenge = crypto.randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + CHALLENGE_MINUTES * 60_000);
    await tx.query(
      "INSERT INTO login_challenges (token_hash, user_id, email_hash, expires_at) VALUES ($1, $2, $3, $4)",
      [hashToken(challenge), user.id, emailHash, expiresAt],
    );
    return { ok: true, result: { challenge, expiresAt } };
  });
  if (!res.ok) throw new UnauthenticatedError(res.message ?? "E-mail ou senha inválidos.");
  return res.result;
}

/** Segunda etapa: troca o pedido e o código (do aplicativo ou de reserva) pela sessão. */
export async function completeLogin(
  input: { challenge: string | null | undefined; code: string } & Client,
): Promise<LoginResult> {
  const again = () => new UnauthenticatedError("O tempo para o código acabou. Entre de novo com e-mail e senha.");
  if (!input.challenge) throw again();
  const ip = input.ip ?? null;
  const res = await withTx(systemCtx("auth.login_code"), async (tx) => {
    const pending = await maybeOne<{ user_id: string; email_hash: string }>(
      tx,
      `SELECT c.user_id, c.email_hash FROM login_challenges c JOIN users u ON u.id = c.user_id AND u.is_active
       WHERE c.token_hash = $1 AND c.expires_at > now()
         -- Trocar a senha no meio do caminho invalida o pedido.
         AND u.password_set_at <= c.created_at`,
      [hashToken(input.challenge!)],
    );
    if (!pending) return "expired" as const;
    await assertAttemptsLeft(tx, pending.email_hash, ip);
    const used = await spendSecondFactor(tx, pending.user_id, input.code);
    await recordAttempt(tx, pending.email_hash, ip, used !== null);
    if (!used) return "wrong" as const;
    const membership = await activeMembership(tx, pending.user_id);
    const spent = await tx.query("DELETE FROM login_challenges WHERE token_hash = $1", [hashToken(input.challenge!)]);
    if (!membership || !spent.rowCount) return "expired" as const;
    return openSession(tx, pending.user_id, membership.organization_id, input);
  });
  if (res === "expired") throw again();
  if (res === "wrong") throw new UnauthenticatedError("Código incorreto. Use o que aparece agora no aplicativo.");
  return res;
}

/** Resolve a sessão a partir do token do cookie. Retorna null se inválida/expirada. */
export async function resolveSession(token: string | undefined | null): Promise<AuthContext | null> {
  if (!token || token.length < 20 || token.length > 200) return null;
  return withTx(systemCtx("auth.resolve_session"), async (tx) => {
    const row = await maybeOne<{
      session_id: string;
      last_seen_at: Date;
      user_id: string;
      user_name: string;
      email: string;
      must_change_password: boolean;
      organization_id: string;
      organization_name: string;
      role: string;
      is_principal: boolean;
    }>(
      tx,
      `SELECT s.id AS session_id, s.last_seen_at, u.id AS user_id, u.name AS user_name, u.email,
              u.must_change_password, o.id AS organization_id, o.name AS organization_name, m.role,
              o.principal_user_id IS NOT DISTINCT FROM u.id AS is_principal
       FROM sessions s
       JOIN users u ON u.id = s.user_id AND u.is_active
       JOIN organizations o ON o.id = s.organization_id
       JOIN memberships m ON m.organization_id = s.organization_id AND m.user_id = s.user_id AND m.deactivated_at IS NULL
       WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()`,
      [hashToken(token)],
    );
    if (!row || !isRole(row.role)) return null;
    if (Date.now() - new Date(row.last_seen_at).getTime() > TOUCH_INTERVAL_MS) {
      await tx.query("UPDATE sessions SET last_seen_at = now() WHERE id = $1", [row.session_id]);
    }
    return {
      sessionId: row.session_id,
      userId: row.user_id,
      userName: row.user_name,
      email: row.email,
      organizationId: row.organization_id,
      organizationName: row.organization_name,
      role: row.role,
      mustChangePassword: row.must_change_password,
      isPrincipal: row.is_principal,
    };
  });
}

export async function revokeSession(token: string): Promise<void> {
  await withTx(systemCtx("auth.logout"), async (tx) => {
    await tx.query("UPDATE sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL", [
      hashToken(token),
    ]);
  });
}

export async function revokeAllSessions(
  userId: string,
  opts: { exceptSessionId?: string; organizationId?: string } = {},
): Promise<void> {
  await withTx(systemCtx("auth.revoke_all"), async (tx) => {
    await tx.query(
      `UPDATE sessions SET revoked_at = now()
       WHERE user_id = $1 AND revoked_at IS NULL AND ($2::uuid IS NULL OR id <> $2) AND ($3::uuid IS NULL OR organization_id = $3)`,
      [userId, opts.exceptSessionId ?? null, opts.organizationId ?? null],
    );
  });
}

/**
 * Operação local (terminal do servidor): define uma nova senha definitiva para
 * a conta, libera o bloqueio por tentativas e encerra as sessões abertas; com
 * `clearTwoFactor`, também desliga as duas etapas (celular perdido). Usada
 * quando a única pessoa administradora esquece a senha. Retorna false se o
 * e-mail não existir.
 */
export async function operatorResetPassword(
  emailInput: string,
  password: string,
  opts: { clearTwoFactor?: boolean } = {},
): Promise<boolean> {
  const email = emailInput.trim().toLowerCase();
  const problem = validatePasswordStrength(password);
  if (problem) throw new ValidationError(problem);
  const passwordHash = await hashPassword(password);
  return withTx(systemCtx("operator.reset_password"), async (tx) => {
    const user = await maybeOne<{ id: string; email: string }>(tx, "SELECT id, email FROM users WHERE email = $1", [
      email,
    ]);
    if (!user) return false;
    await replacePassword(tx, user, passwordHash, {
      action: "user.password_reset_by_operator",
      clearTwoFactor: opts.clearTwoFactor,
    });
    return true;
  });
}

/** Senha nova e definitiva: libera o bloqueio, encerra as sessões e cancela links de recuperação pendentes. */
export async function replacePassword(
  tx: Tx,
  user: { id: string; email: string },
  passwordHash: string,
  o: { action: string; clearTwoFactor?: boolean },
): Promise<void> {
  await tx.query(
    "UPDATE users SET password_hash = $2, must_change_password = false, password_set_at = now() WHERE id = $1",
    [user.id, passwordHash],
  );
  await tx.query("DELETE FROM login_attempts WHERE email_hash = $1 AND NOT success", [hashEmail(user.email)]);
  await tx.query("DELETE FROM login_challenges WHERE user_id = $1", [user.id]);
  await tx.query("DELETE FROM password_resets WHERE user_id = $1 AND used_at IS NULL", [user.id]);
  await tx.query("UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [user.id]);
  const cleared = o.clearTwoFactor
    ? (await tx.query("DELETE FROM user_two_factor WHERE user_id = $1", [user.id])).rowCount
    : 0;
  const orgs = await tx.query<{ organization_id: string }>(
    "SELECT organization_id FROM memberships WHERE user_id = $1",
    [user.id],
  );
  for (const { organization_id } of orgs.rows)
    await audit(
      tx,
      { type: "system" },
      {
        organizationId: organization_id,
        action: o.action,
        entityType: "user",
        entityId: user.id,
        metadata: cleared ? { twoFactorCleared: true } : {},
      },
    );
}
