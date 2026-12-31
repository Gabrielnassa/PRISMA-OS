import crypto from "node:crypto";
import { maybeOne, one, systemCtx, withTx, type Tx } from "../db";
import { open, seal } from "../crypto/secrets";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import { audit, userActor } from "../services/audit";
import { hitRateLimit } from "../services/rate-limit";
import { verifyPassword } from "./password";
import { base32, matchTotp, otpauthUri } from "./totp";
import type { AuthContext } from "./types";

const ISSUER = "PRISMA OS";
const RECOVERY_CODES = 8;
const context = (userId: string) => `totp:${userId}`;

interface Row {
  secret_sealed: string;
  enabled_at: Date | null;
  last_step: string;
  recovery_hashes: string[];
}

export interface TwoFactorStatus {
  enabledAt: string | null;
  recoveryLeft: number;
}

/** 12 caracteres sem letras ambíguas de ler, em três grupos: "ABCD-EFGH-2345". */
const newRecoveryCode = () =>
  base32(crypto.randomBytes(8))
    .slice(0, 12)
    .replace(/(.{4})(?=.)/g, "$1-");
const recoveryHash = (userId: string, code: string) =>
  crypto
    .createHash("sha256")
    .update(`${userId}:${code.toUpperCase().replace(/[^A-Z2-7]/g, "")}`)
    .digest("hex");

const load = (tx: Tx, userId: string, lock = false) =>
  maybeOne<Row>(
    tx,
    `SELECT secret_sealed, enabled_at, last_step::text, recovery_hashes FROM user_two_factor WHERE user_id = $1 ${lock ? "FOR UPDATE" : ""}`,
    [userId],
  );

export const twoFactorEnabled = async (tx: Tx, userId: string) => Boolean((await load(tx, userId))?.enabled_at);

export async function twoFactorStatus(auth: AuthContext): Promise<TwoFactorStatus> {
  const row = await withTx(systemCtx("two_factor.status"), (tx) => load(tx, auth.userId));
  return row?.enabled_at
    ? { enabledAt: row.enabled_at.toISOString(), recoveryLeft: row.recovery_hashes.length }
    : { enabledAt: null, recoveryLeft: 0 };
}

/**
 * Confere o código do aplicativo ou um código de reserva e o gasta: nenhum dos
 * dois vale duas vezes. Devolve qual foi usado, ou null.
 */
export async function spendSecondFactor(tx: Tx, userId: string, input: string): Promise<"app" | "recovery" | null> {
  const row = await load(tx, userId, true);
  if (!row?.enabled_at) return null;
  const digits = input.replace(/\s/g, "");
  if (/^\d{6}$/.test(digits)) {
    let secret: string;
    try {
      secret = open(row.secret_sealed, context(userId));
    } catch {
      throw new ValidationError(
        "O servidor não conseguiu ler o seu autenticador (a chave APP_SECRET_KEY mudou). Use um código de reserva.",
      );
    }
    const step = matchTotp(secret, digits, Number(row.last_step));
    if (step === null) return null;
    await tx.query("UPDATE user_two_factor SET last_step = $2 WHERE user_id = $1", [userId, step]);
    return "app";
  }
  const hash = recoveryHash(userId, input);
  if (!row.recovery_hashes.includes(hash)) return null;
  await tx.query("UPDATE user_two_factor SET recovery_hashes = array_remove(recovery_hashes, $2) WHERE user_id = $1", [
    userId,
    hash,
  ]);
  return "recovery";
}

/** Pede a senha de novo: uma sessão esquecida aberta não basta para mexer nas duas etapas. */
async function checkPassword(tx: Tx, auth: AuthContext, password: string) {
  const user = await one<{ password_hash: string }>(tx, "SELECT password_hash FROM users WHERE id = $1", [auth.userId]);
  if (!(await verifyPassword(password, user.password_hash)))
    throw new ValidationError("A senha não confere.", { password: "Senha incorreta." });
}

const limit = (auth: AuthContext) => hitRateLimit(`two_factor:${auth.userId}`, 10, 900);

export async function beginTwoFactor(auth: AuthContext, password: string): Promise<{ secret: string; uri: string }> {
  await limit(auth);
  const secret = base32(crypto.randomBytes(20));
  const sealed = seal(secret, context(auth.userId));
  await withTx(systemCtx("two_factor.begin"), async (tx) => {
    await checkPassword(tx, auth, password);
    const r = await tx.query(
      `INSERT INTO user_two_factor (user_id, secret_sealed) VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE SET secret_sealed = EXCLUDED.secret_sealed, last_step = 0, created_at = now()
       WHERE user_two_factor.enabled_at IS NULL`,
      [auth.userId, sealed],
    );
    if (!r.rowCount) throw new ConflictError("As duas etapas já estão ligadas.");
  });
  return { secret, uri: otpauthUri(secret, auth.email, ISSUER) };
}

/** Liga com o primeiro código certo, encerra as outras sessões e devolve os códigos de reserva (só agora). */
export async function confirmTwoFactor(auth: AuthContext, code: string): Promise<string[]> {
  await limit(auth);
  const codes = Array.from({ length: RECOVERY_CODES }, newRecoveryCode);
  await withTx(systemCtx("two_factor.confirm"), async (tx) => {
    const row = await load(tx, auth.userId, true);
    if (!row) throw new NotFoundError("Comece de novo: o código para ligar não foi gerado.");
    if (row.enabled_at) throw new ConflictError("As duas etapas já estão ligadas.");
    const step = matchTotp(open(row.secret_sealed, context(auth.userId)), code.replace(/\s/g, ""), 0);
    if (step === null)
      throw new ValidationError("Código incorreto. Confira se o relógio do celular está no automático.", {
        code: "Use o código que aparece agora no aplicativo.",
      });
    await tx.query(
      "UPDATE user_two_factor SET enabled_at = now(), last_step = $2, recovery_hashes = $3 WHERE user_id = $1",
      [auth.userId, step, codes.map((c) => recoveryHash(auth.userId, c))],
    );
    await tx.query("UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL", [
      auth.userId,
      auth.sessionId,
    ]);
    await log(tx, auth, "user.two_factor_enabled");
  });
  return codes;
}

const log = (tx: Tx, auth: AuthContext, action: string, userId = auth.userId) =>
  audit(tx, userActor(auth), {
    organizationId: auth.organizationId,
    action,
    entityType: "user",
    entityId: userId,
  });

async function withBothSteps(
  auth: AuthContext,
  input: { password: string; code: string },
  fn: (tx: Tx) => Promise<void>,
) {
  await limit(auth);
  await withTx(systemCtx("two_factor.change"), async (tx) => {
    await checkPassword(tx, auth, input.password);
    if (!(await spendSecondFactor(tx, auth.userId, input.code)))
      throw new ValidationError("Código incorreto.", { code: "Use um código novo do aplicativo ou um de reserva." });
    await fn(tx);
  });
}

export async function disableTwoFactor(auth: AuthContext, input: { password: string; code: string }): Promise<void> {
  await withBothSteps(auth, input, async (tx) => {
    await tx.query("DELETE FROM user_two_factor WHERE user_id = $1", [auth.userId]);
    await log(tx, auth, "user.two_factor_disabled");
  });
}

export async function renewRecoveryCodes(
  auth: AuthContext,
  input: { password: string; code: string },
): Promise<string[]> {
  const codes = Array.from({ length: RECOVERY_CODES }, newRecoveryCode);
  await withBothSteps(auth, input, async (tx) => {
    await tx.query("UPDATE user_two_factor SET recovery_hashes = $2 WHERE user_id = $1", [
      auth.userId,
      codes.map((c) => recoveryHash(auth.userId, c)),
    ]);
    await log(tx, auth, "user.recovery_codes_renewed");
  });
  return codes;
}

/** Desliga para outra pessoa (perdeu o celular). A permissão é conferida por quem chama. */
export async function clearTwoFactor(tx: Tx, auth: AuthContext, userId: string): Promise<void> {
  const r = await tx.query("DELETE FROM user_two_factor WHERE user_id = $1", [userId]);
  if (!r.rowCount) throw new NotFoundError("Esta pessoa não usa as duas etapas.");
  await log(tx, auth, "user.two_factor_cleared", userId);
}
