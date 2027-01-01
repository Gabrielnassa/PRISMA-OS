import { many, maybeOne, one, systemCtx, withTx, type Queryable } from "../db";
import { hashPassword, validatePasswordStrength } from "../auth/password";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import { audit } from "./audit";

/**
 * Operação do servidor (`npm run acessos`): deixa a agência com exatamente dois
 * logins, a conta principal e a do sócio, ambos proprietários. Os demais
 * acessos são desativados, não apagados: o que fizeram continua registrado.
 */
export interface LoginSetup {
  name: string;
  email: string;
  password: string;
}

export interface CurrentLogin {
  userId: string;
  name: string;
  email: string;
  role: string;
  isPrincipal: boolean;
}

export async function currentLogins(): Promise<{
  organizationId: string;
  organizationName: string;
  logins: CurrentLogin[];
} | null> {
  return withTx(systemCtx("operator.list_logins"), async (tx) => {
    const orgs = await many<{ id: string; name: string }>(tx, "SELECT id, name FROM organizations ORDER BY created_at");
    if (orgs.length > 1) throw new ConflictError("Há mais de uma agência neste banco. Este comando é para uma só.");
    if (!orgs[0]) return null;
    const rows = await many<{ id: string; name: string; email: string; role: string; is_principal: boolean }>(
      tx,
      `SELECT u.id, u.name, u.email, m.role, o.principal_user_id IS NOT DISTINCT FROM u.id AS is_principal
       FROM memberships m JOIN users u ON u.id = m.user_id JOIN organizations o ON o.id = m.organization_id
       WHERE m.organization_id = $1 AND m.deactivated_at IS NULL ORDER BY m.created_at`,
      [orgs[0].id],
    );
    return {
      organizationId: orgs[0].id,
      organizationName: orgs[0].name,
      logins: rows.map((r) => ({
        userId: r.id,
        name: r.name,
        email: r.email,
        role: r.role,
        isPrincipal: r.is_principal,
      })),
    };
  });
}

function clean(input: LoginSetup): LoginSetup {
  const email = input.email.trim().toLowerCase();
  const name = input.name.trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new ValidationError(`E-mail inválido: ${input.email}`);
  if (name.length < 2) throw new ValidationError("Informe o nome.");
  const problem = validatePasswordStrength(input.password);
  if (problem) throw new ValidationError(`${email}: ${problem}`);
  return { name, email, password: input.password };
}

/** Cria ou atualiza um login. `reuseId`: conta atual que passa a usar este e-mail, mantendo o que já fez. */
async function saveLogin(tx: Queryable, organizationId: string, l: LoginSetup, reuseId?: string): Promise<string> {
  const byEmail = await maybeOne<{ id: string }>(tx, "SELECT id FROM users WHERE email = $1", [l.email]);
  const id = byEmail?.id ?? reuseId;
  const hash = await hashPassword(l.password);
  const user = id
    ? await one<{ id: string }>(
        tx,
        `UPDATE users SET email = $2, name = $3, password_hash = $4, must_change_password = false, password_set_at = now(), is_active = true
         WHERE id = $1 RETURNING id`,
        [id, l.email, l.name, hash],
      )
    : await one<{ id: string }>(
        tx,
        "INSERT INTO users (email, name, password_hash, must_change_password) VALUES ($1, $2, $3, false) RETURNING id",
        [l.email, l.name, hash],
      );
  await tx.query(
    `INSERT INTO memberships (organization_id, user_id, role) VALUES ($1, $2, 'owner')
     ON CONFLICT (organization_id, user_id) DO UPDATE SET role = 'owner', deactivated_at = NULL`,
    [organizationId, user.id],
  );
  await tx.query("UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [user.id]);
  return user.id;
}

export async function setupTwoLogins(input: {
  organizationId: string;
  principal: LoginSetup;
  partner: LoginSetup;
  /** Conta atual que vira a principal (troca o e-mail e mantém o histórico). */
  principalFrom?: string;
}): Promise<{ principalId: string; partnerId: string; deactivated: string[] }> {
  const principal = clean(input.principal);
  const partner = clean(input.partner);
  if (principal.email === partner.email) throw new ValidationError("Os dois logins precisam de e-mails diferentes.");
  return withTx(systemCtx("operator.two_logins"), async (tx) => {
    if (!(await maybeOne(tx, "SELECT 1 FROM organizations WHERE id = $1 FOR UPDATE", [input.organizationId])))
      throw new NotFoundError("Agência não encontrada.");
    if (input.principalFrom) {
      const from = await maybeOne<{ email: string }>(
        tx,
        "SELECT u.email FROM users u JOIN memberships m ON m.user_id = u.id WHERE u.id = $1 AND m.organization_id = $2",
        [input.principalFrom, input.organizationId],
      );
      if (!from) throw new NotFoundError("Conta atual não encontrada nesta agência.");
      if (from.email === partner.email) throw new ValidationError("A conta do sócio não pode virar a conta principal.");
    }
    const principalId = await saveLogin(tx, input.organizationId, principal, input.principalFrom);
    const partnerId = await saveLogin(tx, input.organizationId, partner);
    await tx.query("UPDATE organizations SET principal_user_id = $2 WHERE id = $1", [
      input.organizationId,
      principalId,
    ]);
    const others = await many<{ user_id: string; email: string }>(
      tx,
      `UPDATE memberships m SET deactivated_at = now() FROM users u
       WHERE u.id = m.user_id AND m.organization_id = $1 AND m.deactivated_at IS NULL AND m.user_id <> ALL ($2::uuid[])
       RETURNING m.user_id, u.email`,
      [input.organizationId, [principalId, partnerId]],
    );
    await tx.query(
      "UPDATE sessions SET revoked_at = now() WHERE organization_id = $1 AND user_id = ANY ($2::uuid[]) AND revoked_at IS NULL",
      [input.organizationId, others.map((o) => o.user_id)],
    );
    await audit(
      tx,
      { type: "system" },
      {
        organizationId: input.organizationId,
        action: "user.two_logins_set",
        entityType: "organization",
        entityId: input.organizationId,
        metadata: { principal: principal.email, partner: partner.email, deactivated: others.map((o) => o.email) },
      },
    );
    return { principalId, partnerId, deactivated: others.map((o) => o.email) };
  });
}

/**
 * Operação do servidor (`npm run atividade`): define a conta que vê a atividade
 * das outras pessoas, ou nenhuma (`null`). Só vale para quem é proprietário.
 */
export async function setPrincipalAccount(emailInput: string | null): Promise<void> {
  const current = await currentLogins();
  if (!current) throw new NotFoundError("Ainda não há agência neste banco. Faça o primeiro acesso antes.");
  const email = emailInput?.trim().toLowerCase();
  const login = email ? current.logins.find((l) => l.email === email) : null;
  if (email && !login) throw new NotFoundError(`Nenhum login ativo com o e-mail ${email}.`);
  if (login && login.role !== "owner")
    throw new ValidationError("Esta conta precisa ter o papel Proprietário. Mude em Equipe e tente de novo.");
  await withTx(systemCtx("operator.set_principal"), async (tx) => {
    await tx.query("UPDATE organizations SET principal_user_id = $2 WHERE id = $1", [
      current.organizationId,
      login?.userId ?? null,
    ]);
    await audit(
      tx,
      { type: "system" },
      {
        organizationId: current.organizationId,
        action: login ? "organization.principal_set" : "organization.principal_removed",
        entityType: "organization",
        entityId: current.organizationId,
        metadata: login ? { principal: login.email } : {},
      },
    );
  });
}
