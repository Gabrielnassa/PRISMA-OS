import { migrate, type MigrationResult } from "../db/migrate";
import { SupabaseStorageDriver } from "../storage/supabase";
import { ensureRoles } from "./managed-database";

/** Resultado da preparação do banco ao ligar o site (lido pela tela de saúde). */
export type StartupState = { status: "ok" | "failed"; detail: string };
const KEY = Symbol.for("prisma.startup");
type Holder = { [KEY]?: StartupState };

export const startupState = (): StartupState | null => (globalThis as Holder)[KEY] ?? null;

/**
 * Aplica as migrations pendentes ao ligar o site, para hospedagens sem
 * terminal (Hostinger sem VPS). Só roda com MIGRATE_ON_START=true. Com
 * SUPABASE_ADMIN_URL, também cria os usuários do banco e a pasta de arquivos
 * na primeira vez. Uma falha não derruba o site: fica no registro e em
 * Integrações > Saúde do sistema.
 */
export async function prepareDatabase(): Promise<void> {
  if (process.env.MIGRATE_ON_START !== "true") return;
  const migrationUrl = process.env.MIGRATION_DATABASE_URL?.trim();
  const appUrl = process.env.DATABASE_URL?.trim();
  const adminUrl = process.env.SUPABASE_ADMIN_URL?.trim();
  let state: StartupState;
  try {
    if (!migrationUrl) throw new Error("MIGRATE_ON_START=true exige MIGRATION_DATABASE_URL.");
    let created = false;
    if (adminUrl) {
      if (!appUrl) throw new Error("SUPABASE_ADMIN_URL exige DATABASE_URL.");
      created = await ensureRoles({
        adminUrl,
        ownerUrl: migrationUrl,
        appUrl,
        ca: process.env.DATABASE_CA_CERT,
      });
      await prepareBucket();
    }
    const r = await migrateWithRetry({ migrationUrl, appUrl }, created ? 4 : 1);
    state = {
      status: "ok",
      detail: r.applied.length
        ? `Banco atualizado agora: ${r.applied.join(", ")}.`
        : `Banco em dia (${r.skipped.length} atualizações aplicadas).`,
    };
    if (adminUrl) state.detail += " O preparo terminou: apague SUPABASE_ADMIN_URL das variáveis do site.";
  } catch (err) {
    state = { status: "failed", detail: `Não foi possível atualizar o banco: ${explain(err as Error)}` };
  }
  log(state.status === "ok" ? "info" : "error", "startup.database", state.detail);
  (globalThis as Holder)[KEY] = state;
}

/** Usuário recém-criado: o pooler pode levar alguns segundos para aceitá-lo. */
async function migrateWithRetry(opts: Parameters<typeof migrate>[0], attempts: number): Promise<MigrationResult> {
  for (let i = 1; ; i++) {
    try {
      return await migrate(opts);
    } catch (err) {
      if (i >= attempts || !isLoginError(err as Error)) throw err;
      await new Promise((r) => setTimeout(r, 2_000 * i));
    }
  }
}

/** A pasta tem linha própria na tela de saúde: a falha aqui não impede o banco. */
async function prepareBucket(): Promise<void> {
  const { STORAGE_DRIVER, SUPABASE_URL: url, SUPABASE_SECRET_KEY: secretKey, SUPABASE_BUCKET } = process.env;
  if (STORAGE_DRIVER !== "supabase" || !url || !secretKey) return;
  try {
    await new SupabaseStorageDriver({
      url: url.trim(),
      secretKey: secretKey.trim(),
      bucket: SUPABASE_BUCKET?.trim() || "prisma",
      timeoutMs: 15_000,
    }).ensureBucket();
  } catch (err) {
    log("error", "startup.storage", (err as Error).message);
  }
}

const isLoginError = (err: Error & { code?: string }) =>
  err.code === "28P01" || err.code === "28000" || /tenant or user not found|authentication failed/i.test(err.message);

/** Os erros mais comuns de uma instalação nova, com o que conferir. */
function explain(err: Error & { code?: string }): string {
  if (isLoginError(err))
    return `o banco recusou o usuário ou a senha. Confira a senha do banco e o endereço do Session pooler; se o PRISMA já funcionava, apague SUPABASE_ADMIN_URL (${err.message})`;
  if (err.code === "ENOTFOUND" || err.code === "ECONNREFUSED" || err.code === "ETIMEDOUT")
    return `o banco não respondeu. Confira o endereço do Session pooler e se o projeto do Supabase não está pausado (${err.message})`;
  return err.message;
}

function log(level: "info" | "error", msg: string, detail: string): void {
  console.log(JSON.stringify({ level, msg, detail }));
}
