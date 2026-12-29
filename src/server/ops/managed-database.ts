import crypto from "node:crypto";
import pg from "pg";
import { pgConfig } from "../db/connection";

/**
 * Prepara um PostgreSQL gerenciado (Supabase) para o PRISMA OS: cria o usuário
 * dono das tabelas e o usuário da aplicação, que fica sujeito ao isolamento
 * por cliente (RLS). Pode rodar de novo: troca as senhas e mantém os dados.
 */
export async function prepareRoles(adminUrl: string, ca = ""): Promise<{ ownerUrl: string; appUrl: string }> {
  const ownerPassword = crypto.randomBytes(24).toString("hex");
  const appPassword = crypto.randomBytes(24).toString("hex");
  const client = new pg.Client(pgConfig(adminUrl, ca));
  await client.connect();
  try {
    const { rows } = await client.query<{ db: string; version: number }>(
      "SELECT current_database() AS db, current_setting('server_version_num')::int AS version",
    );
    const info = rows[0]!;
    if (info.version < 160000) throw new Error("É preciso PostgreSQL 16 ou mais novo.");
    await client.query("BEGIN");
    for (const [role, password, extra] of [
      ["prisma_owner", ownerPassword, "CREATEROLE"],
      ["prisma_app_login", appPassword, ""],
    ] as const) {
      const exists = (await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [role])).rowCount;
      await client.query(
        `${exists ? "ALTER" : "CREATE"} ROLE ${role} LOGIN ${extra} PASSWORD ${pg.escapeLiteral(password)}`,
      );
    }
    await client.query(`GRANT CREATE, CONNECT ON DATABASE ${pg.escapeIdentifier(info.db)} TO prisma_owner`);
    await client.query(`GRANT CONNECT ON DATABASE ${pg.escapeIdentifier(info.db)} TO prisma_app_login`);
    await client.query("GRANT USAGE, CREATE ON SCHEMA public TO prisma_owner WITH GRANT OPTION");
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    await client.end();
  }
  return {
    ownerUrl: withUser(adminUrl, "prisma_owner", ownerPassword),
    appUrl: withUser(adminUrl, "prisma_app_login", appPassword),
  };
}

/** Troca o usuário da URL, mantendo o sufixo do projeto exigido pelo pooler do Supabase ("papel.projeto"). */
export function withUser(url: string, role: string, password: string): string {
  const u = new URL(url);
  const suffix = decodeURIComponent(u.username).match(/\.[a-z0-9]{20}$/)?.[0] ?? "";
  u.username = `${role}${suffix}`;
  u.password = password;
  return u.toString();
}
