import pg from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { one, systemCtx, withTx } from "../../src/server/db";
import { migrate } from "../../src/server/db/migrate";
import { resetEnvCache } from "../../src/server/env";
import { waitForWorkerRun } from "../../src/server/jobs/kick";
import { enqueueJob } from "../../src/server/jobs/queue";
import { runDueTasks, type ScheduledTask } from "../../src/server/jobs/schedules";
import { copyDatabase, copyFiles } from "../../src/server/ops/copy-installation";
import { ensureRoles, withUser } from "../../src/server/ops/managed-database";
import { prepareDatabase, startupState } from "../../src/server/ops/startup";
import { healthChecks } from "../../src/server/services/health";
import { resetSetupCache, runSetup, setupAvailable } from "../../src/server/services/setup";
import { createClient } from "../../src/server/services/clients";
import { storage } from "../../src/server/storage";
import { SupabaseStorageDriver } from "../../src/server/storage/supabase";
import { POST } from "../../src/app/api/tarefas/route";
import { fakeSupabaseStorage } from "../support/fake-supabase-storage";
import { TEST_APP_URL, TEST_MIGRATION_URL } from "./global-setup";
import { newOrg } from "./helpers";

const databaseUrl = (url: string, name: string) => {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
};
const COPY_DB = process.env.TEST_COPY_DATABASE ?? "prisma_os_copy";
const COPY_MIGRATION_URL = databaseUrl(TEST_MIGRATION_URL, COPY_DB);
const COPY_APP_URL = databaseUrl(TEST_APP_URL, COPY_DB);

async function emptyDatabase(url: string): Promise<void> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  await c.query(
    "DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS prisma_meta CASCADE; CREATE SCHEMA public",
  );
  await c.end();
}

/** Resumo do conteúdo de cada tabela (menos as que não são copiadas) e das regras do banco. */
async function fingerprint(url: string) {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    const tables = (
      await c.query<{ t: string }>("SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' ORDER BY 1")
    ).rows.map((r) => r.t);
    const rows: Record<string, string> = {};
    for (const t of tables)
      if (!["sessions", "login_attempts", "oauth_states", "scheduled_tasks"].includes(t))
        rows[t] = (
          await c.query<{ h: string }>(
            `SELECT count(*) || ':' || coalesce(md5(string_agg(md5(r::text), '' ORDER BY md5(r::text))), '') AS h FROM ${t} r`,
          )
        ).rows[0]!.h;
    const constraints = (
      await c.query<{ d: string }>(
        `SELECT c.conrelid::regclass || ' ' || c.conname || ' ' || pg_get_constraintdef(c.oid) || c.convalidated AS d
         FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public' ORDER BY 1`,
      )
    ).rows.map((r) => r.d);
    const disabled = await c.query("SELECT 1 FROM pg_trigger WHERE tgenabled = 'D'");
    return { rows, constraints, disabledTriggers: disabled.rowCount };
  } finally {
    await c.end();
  }
}

const ENV = { ...process.env };
function setEnv(vars: Record<string, string>) {
  Object.assign(process.env, vars);
  resetEnvCache();
}
afterEach(async () => {
  await waitForWorkerRun();
  process.env = { ...ENV };
  resetEnvCache();
  resetSetupCache();
});

describe("tarefas recorrentes", () => {
  it("roda no horário, uma vez por vez, e tenta de novo depois de falhar", async () => {
    const run = vi.fn(async () => ({ feitas: 1 }));
    const key = `teste.${Date.now()}`;
    const task: ScheduledTask = { key, startNow: true, next: (n) => new Date(n.getTime() + 3_600_000), run };
    const t0 = new Date();
    const [a, b] = await Promise.all([runDueTasks(t0, [task]), runDueTasks(t0, [task])]);
    expect(a.length + b.length).toBe(1);
    expect(run).toHaveBeenCalledTimes(1);
    expect(await runDueTasks(new Date(t0.getTime() + 60_000), [task])).toHaveLength(0);

    run.mockRejectedValueOnce(new Error("fora do ar"));
    const t1 = new Date(t0.getTime() + 3_600_001);
    expect((await runDueTasks(t1, [task]))[0]).toMatchObject({ ok: false, error: "fora do ar" });
    expect(await runDueTasks(new Date(t1.getTime() + 5 * 60_000), [task])).toHaveLength(0);
    expect(await runDueTasks(new Date(t1.getTime() + 10 * 60_000), [task])).toEqual([
      { key, ok: true, result: { feitas: 1 } },
    ]);
  });
});

describe("processamento sem worker próprio", () => {
  const SECRET = "0123456789abcdef0123456789abcdef";
  const call = (auth?: string) =>
    POST(
      new Request("https://prisma.teste.example/api/tarefas", {
        method: "POST",
        headers: auth ? { authorization: `Bearer ${auth}` } : {},
      }),
    );

  it("recusa chamadas sem o segredo ou com worker próprio", async () => {
    expect((await call()).status).toBe(401);
    setEnv({ TASKS_SECRET: SECRET, WORKER_MODE: "agendado" });
    expect((await call()).status).toBe(401);
    expect((await call("errado")).status).toBe(401);
    setEnv({ TASKS_SECRET: SECRET, WORKER_MODE: "processo" });
    expect((await call(SECRET)).status).toBe(409);
  });

  it("processa a fila quando a hospedagem chama e quando chega uma tarefa nova", async () => {
    setEnv({ TASKS_SECRET: SECRET, WORKER_MODE: "agendado" });
    const { owner } = await newOrg();
    const enqueue = (n: string) =>
      withTx(systemCtx("teste"), (tx) =>
        enqueueJob(tx, {
          organizationId: owner.organizationId,
          clientId: null,
          type: "email.send",
          payload: { to: ["a@b.co"], subject: "x", text: "y" },
          idempotencyKey: n,
          createdBy: null,
          maxAttempts: 1,
        }),
      );
    const status = (id: string) =>
      withTx(systemCtx("teste"), (tx) => one<{ status: string }>(tx, "SELECT status FROM jobs WHERE id = $1", [id]));

    const first = await enqueue("chamada");
    expect((await call(SECRET)).status).toBe(202);
    await waitForWorkerRun();
    expect((await status(first.job.id)).status).not.toBe("queued");

    const second = await enqueue("sozinha");
    await vi.waitFor(async () => expect((await status(second.job.id)).status).not.toBe("queued"), { timeout: 5_000 });

    const health = await healthChecks();
    expect(health.checks.find((c) => c.name === "Worker de tarefas")).toMatchObject({ ok: true });
    expect(health.checks.find((c) => c.name === "Geração de artes")).toMatchObject({ ok: true });
  });
});

describe("mudança de servidor", () => {
  it("copia banco e arquivos para uma instalação vazia, sem perder nada, e recusa a segunda cópia", async () => {
    const { owner, email } = await newOrg("Agência que muda");
    const { id } = await createClient(owner, { name: "Cliente que muda", segment: "Teste" });
    await storage().put("media/mudanca/1.png", Buffer.from("arquivo"));

    await emptyDatabase(COPY_MIGRATION_URL);
    await migrate({ migrationUrl: COPY_MIGRATION_URL, appUrl: COPY_APP_URL });
    const counts = await copyDatabase({ sourceUrl: TEST_MIGRATION_URL, targetUrl: COPY_MIGRATION_URL });
    expect(counts.clients).toBeGreaterThanOrEqual(1);

    const [before, after] = await Promise.all([fingerprint(TEST_MIGRATION_URL), fingerprint(COPY_MIGRATION_URL)]);
    expect(after.rows).toEqual(before.rows);
    expect(after.constraints).toEqual(before.constraints);
    expect(after.disabledTriggers).toBe(0);

    // No destino, a aplicação continua enxergando só o que é da própria agência, e o login vale.
    const app = new pg.Client({ connectionString: COPY_APP_URL });
    await app.connect();
    try {
      expect((await app.query("SELECT id FROM clients")).rowCount).toBe(0);
      await app.query("SELECT set_config('app.user_id', $1, false)", [owner.userId]);
      expect((await app.query("SELECT id FROM clients")).rows).toEqual([{ id }]);
      await app.query("SELECT set_config('app.system', 'on', false)");
      expect((await app.query("SELECT 1 FROM users WHERE email = $1", [email])).rowCount).toBe(1);
      // A numeração automática segue depois do que foi copiado.
      await app.query(
        "INSERT INTO audit_logs (organization_id, actor_type, action, entity_type) VALUES ($1, 'system', 'teste', 'teste')",
        [owner.organizationId],
      );
    } finally {
      await app.end();
    }
    await expect(copyDatabase({ sourceUrl: TEST_MIGRATION_URL, targetUrl: COPY_MIGRATION_URL })).rejects.toThrow(
      /já tem uma agência/,
    );

    const secretKey = "sb_secret_chave-de-teste-0123456789";
    const fake = fakeSupabaseStorage({ secretKey });
    const target = new SupabaseStorageDriver({
      url: "https://projeto.supabase.co",
      secretKey,
      bucket: "prisma",
      fetch: fake.fetch,
    });
    expect(await copyFiles(storage(), target)).toBeGreaterThanOrEqual(1);
    expect(fake.files.get("prisma/media/mudanca/1.png")?.toString()).toBe("arquivo");
  });

  it("não copia entre versões diferentes nem deixa o destino pela metade", async () => {
    await emptyDatabase(COPY_MIGRATION_URL);
    await migrate({ migrationUrl: COPY_MIGRATION_URL, appUrl: COPY_APP_URL });
    const c = new pg.Client({ connectionString: COPY_MIGRATION_URL });
    await c.connect();
    try {
      await c.query("UPDATE prisma_meta.schema_migrations SET checksum = 'x' WHERE version LIKE '0001%'");
      await expect(copyDatabase({ sourceUrl: TEST_MIGRATION_URL, targetUrl: COPY_MIGRATION_URL })).rejects.toThrow(
        /versões diferentes/,
      );
      expect((await c.query("SELECT 1 FROM organizations")).rowCount).toBe(0);
    } finally {
      await c.end();
    }
  });
});

describe("instalação pelo zip, sem terminal", () => {
  const OWNER = "prisma_teste_zip_dono";
  const APP = "prisma_teste_zip_site";
  const ownerUrl = withUser(COPY_MIGRATION_URL, OWNER, "dono-1");
  const appUrl = withUser(COPY_MIGRATION_URL, APP, "site-1");
  const asAdmin = async (run: (c: pg.Client) => Promise<unknown>) => {
    const c = new pg.Client({ connectionString: COPY_MIGRATION_URL });
    await c.connect();
    await run(c).finally(() => c.end());
  };
  const dropRoles = () =>
    asAdmin(async (c) => {
      for (const role of [OWNER, APP])
        if ((await c.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [role])).rowCount) {
          await c.query(`GRANT ${role} TO CURRENT_USER`);
          await c.query(`DROP OWNED BY ${role} CASCADE`);
          await c.query(`DROP ROLE ${role}`);
        }
    });

  it("o site cria os usuários e as tabelas ao ligar, e ligar de novo não muda nada", async () => {
    await dropRoles();
    await emptyDatabase(COPY_MIGRATION_URL);
    try {
      const opts = { adminUrl: COPY_MIGRATION_URL, ownerUrl, appUrl };
      // Dois processos ligando juntos: só um cria, e nenhum falha.
      expect((await Promise.all([ensureRoles(opts), ensureRoles(opts)])).sort()).toEqual([false, true]);
      expect(await ensureRoles(opts)).toBe(false);
      // Variáveis geradas de novo: as senhas novas passam a valer.
      const again = { ...opts, ownerUrl: withUser(ownerUrl, OWNER, "dono-2"), appUrl: withUser(appUrl, APP, "site-2") };
      expect(await ensureRoles(again)).toBe(true);
      await expect(ensureRoles({ ...opts, appUrl: ownerUrl })).rejects.toThrow(/usuários diferentes/);

      // Neste servidor de testes o papel prisma_app já existe e é de outro usuário.
      await asAdmin((c) => c.query(`GRANT prisma_app TO ${OWNER} WITH ADMIN OPTION`));
      const fake = fakeSupabaseStorage({ secretKey: "sb_secret_chave-de-teste-0123456789" });
      vi.stubGlobal("fetch", fake.fetch);
      setEnv({
        MIGRATE_ON_START: "true",
        SUPABASE_ADMIN_URL: COPY_MIGRATION_URL,
        MIGRATION_DATABASE_URL: again.ownerUrl,
        DATABASE_URL: again.appUrl,
        STORAGE_DRIVER: "supabase",
        SUPABASE_URL: "https://projeto.supabase.co",
        SUPABASE_SECRET_KEY: "sb_secret_chave-de-teste-0123456789",
      });
      await prepareDatabase();
      expect(startupState()).toMatchObject({ status: "ok" });
      expect(startupState()?.detail).toMatch(/Banco atualizado agora.*apague SUPABASE_ADMIN_URL/);
      expect(fake.calls).toContain("POST /bucket");

      // O site entra com o usuário sem posse das tabelas e não enxerga nada de outra agência.
      const app = new pg.Client({ connectionString: again.appUrl });
      await app.connect();
      try {
        expect((await app.query("SELECT 1 FROM organizations")).rowCount).toBe(0);
        await expect(app.query("DROP TABLE clients")).rejects.toThrow(/must be owner/);
      } finally {
        await app.end();
      }

      // Depois do preparo, a variável sai e o site continua ligando.
      delete process.env.SUPABASE_ADMIN_URL;
      await prepareDatabase();
      expect(startupState()?.detail).toMatch(/^Banco em dia \(\d+ atualizações aplicadas\)\.$/);
    } finally {
      vi.unstubAllGlobals();
      await dropRoles();
      await emptyDatabase(COPY_MIGRATION_URL);
    }
  });

  it("senha do banco errada: o site liga e o registro diz o que conferir", async () => {
    setEnv({
      MIGRATE_ON_START: "true",
      SUPABASE_ADMIN_URL: withUser(
        COPY_MIGRATION_URL,
        decodeURIComponent(new URL(COPY_MIGRATION_URL).username),
        "errada",
      ),
      MIGRATION_DATABASE_URL: ownerUrl,
      DATABASE_URL: appUrl,
    });
    await prepareDatabase();
    expect(startupState()).toMatchObject({ status: "failed" });
    expect(startupState()?.detail).toMatch(/Confira a senha do banco/);
  });
});

describe("primeiro acesso pela tela", () => {
  it("não existe quando já há agência", async () => {
    await newOrg();
    setEnv({ SETUP_CODE: "codigo-de-instalacao" });
    resetSetupCache();
    expect(await setupAvailable()).toBe(false);
    await expect(
      runSetup({
        code: "codigo-de-instalacao",
        organizationName: "Outra",
        ownerName: "Fulano",
        ownerEmail: "f@x.co",
        password: "senha-forte-1",
        passwordAgain: "senha-forte-1",
      }),
    ).rejects.toThrow(/já foi feito/);
  });
});
