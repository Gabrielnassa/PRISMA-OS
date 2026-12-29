import { migrate } from "../db/migrate";

/** Resultado da preparação do banco ao ligar o site (lido pela tela de saúde). */
export type StartupState = { status: "ok" | "failed"; detail: string };
const KEY = Symbol.for("prisma.startup");
type Holder = { [KEY]?: StartupState };

export const startupState = (): StartupState | null => (globalThis as Holder)[KEY] ?? null;

/**
 * Aplica as migrations pendentes ao ligar o site, para hospedagens sem
 * terminal (Hostinger sem VPS). Só roda com MIGRATE_ON_START=true. Uma falha
 * não derruba o site: fica no registro e em Integrações > Saúde do sistema.
 */
export async function prepareDatabase(): Promise<void> {
  if (process.env.MIGRATE_ON_START !== "true") return;
  const migrationUrl = process.env.MIGRATION_DATABASE_URL;
  let state: StartupState;
  try {
    if (!migrationUrl) throw new Error("MIGRATE_ON_START=true exige MIGRATION_DATABASE_URL.");
    const r = await migrate({ migrationUrl, appUrl: process.env.DATABASE_URL });
    state = {
      status: "ok",
      detail: r.applied.length
        ? `Banco atualizado agora: ${r.applied.join(", ")}.`
        : `Banco em dia (${r.skipped.length} atualizações aplicadas).`,
    };
  } catch (err) {
    state = { status: "failed", detail: `Não foi possível atualizar o banco: ${(err as Error).message}` };
  }
  console.log(
    JSON.stringify({ level: state.status === "ok" ? "info" : "error", msg: "startup.database", detail: state.detail }),
  );
  (globalThis as Holder)[KEY] = state;
}
