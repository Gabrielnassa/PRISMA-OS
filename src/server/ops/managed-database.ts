import crypto from "node:crypto";
import pg from "pg";
import { pgConfig } from "../db/connection";

type Role = { name: string; password: string };

/**
 * Prepara um PostgreSQL gerenciado (Supabase) para o PRISMA OS: cria o usuário
 * dono das tabelas e o usuário da aplicação, que fica sujeito ao isolamento
 * por cliente (RLS). Pode rodar de novo: troca as senhas e mantém os dados.
 */
export async function prepareRoles(adminUrl: string, ca = ""): Promise<{ ownerUrl: string; appUrl: string }> {
  const password = () => crypto.randomBytes(24).toString("hex");
  const ownerUrl = withUser(adminUrl, "prisma_owner", password());
  const appUrl = withUser(adminUrl, "prisma_app_login", password());
  await createRoles(adminUrl, ca, { owner: roleOf(ownerUrl), app: roleOf(appUrl) });
  return { ownerUrl, appUrl };
}

/**
 * O mesmo preparo, feito pelo próprio site ao ligar: as senhas já vêm nos
 * endereços e, se os dois usuários entram, nada muda. Devolve se mexeu no banco.
 */
export async function ensureRoles(opts: {
  adminUrl: string;
  ownerUrl: string;
  appUrl: string;
  ca?: string;
}): Promise<boolean> {
  const owner = roleOf(opts.ownerUrl);
  const app = roleOf(opts.appUrl);
  if (owner.name === app.name)
    throw new Error("DATABASE_URL e MIGRATION_DATABASE_URL precisam de usuários diferentes.");
  // Só testa o login de quem já existe: o pooler pode guardar a recusa de um usuário que ainda não foi criado.
  return createRoles(opts.adminUrl, opts.ca, { owner, app }, async () => {
    return (await canLogin(opts.ownerUrl, opts.ca)) && (await canLogin(opts.appUrl, opts.ca));
  });
}

async function createRoles(
  adminUrl: string,
  ca: string | undefined,
  roles: { owner: Role; app: Role },
  alreadyWorks?: () => Promise<boolean>,
): Promise<boolean> {
  const client = new pg.Client(pgConfig(adminUrl, ca));
  await client.connect();
  try {
    const { rows } = await client.query<{ db: string; version: number }>(
      "SELECT current_database() AS db, current_setting('server_version_num')::int AS version",
    );
    const info = rows[0]!;
    if (info.version < 160000) throw new Error("É preciso PostgreSQL 16 ou mais novo.");
    await client.query("BEGIN");
    // Dois processos do site podem ligar ao mesmo tempo.
    await client.query("SELECT pg_advisory_xact_lock(424243)");
    const existing = new Set(
      (
        await client.query<{ rolname: string }>("SELECT rolname FROM pg_roles WHERE rolname = ANY($1)", [
          [roles.owner.name, roles.app.name],
        ])
      ).rows.map((r) => r.rolname),
    );
    if (alreadyWorks && existing.size === 2 && (await alreadyWorks())) {
      await client.query("COMMIT");
      return false;
    }
    for (const [role, extra] of [
      [roles.owner, "CREATEROLE"],
      [roles.app, ""],
    ] as const)
      await client.query(
        `${existing.has(role.name) ? "ALTER" : "CREATE"} ROLE ${pg.escapeIdentifier(role.name)} LOGIN ${extra} PASSWORD ${pg.escapeLiteral(role.password)}`,
      );
    const db = pg.escapeIdentifier(info.db);
    const owner = pg.escapeIdentifier(roles.owner.name);
    await client.query(`GRANT CREATE, CONNECT ON DATABASE ${db} TO ${owner}`);
    await client.query(`GRANT CONNECT ON DATABASE ${db} TO ${pg.escapeIdentifier(roles.app.name)}`);
    await client.query(`GRANT USAGE, CREATE ON SCHEMA public TO ${owner} WITH GRANT OPTION`);
    await client.query("COMMIT");
    return true;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    await client.end();
  }
}

async function canLogin(url: string, ca?: string): Promise<boolean> {
  const client = new pg.Client(pgConfig(url, ca));
  try {
    await client.connect();
    return true;
  } catch {
    return false;
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** Usuário e senha da URL, sem o sufixo do projeto que o pooler do Supabase exige ("papel.projeto"). */
function roleOf(url: string): Role {
  const u = new URL(url);
  const name = decodeURIComponent(u.username).replace(/\.[a-z0-9]{20}$/, "");
  const password = decodeURIComponent(u.password);
  if (!name || !password) throw new Error("O endereço do banco precisa ter usuário e senha.");
  return { name, password };
}

/** Troca o usuário da URL, mantendo o sufixo do projeto exigido pelo pooler do Supabase ("papel.projeto"). */
export function withUser(url: string, role: string, password: string): string {
  const u = new URL(url);
  const suffix = decodeURIComponent(u.username).match(/\.[a-z0-9]{20}$/)?.[0] ?? "";
  u.username = `${role}${suffix}`;
  u.password = password;
  return u.toString();
}
