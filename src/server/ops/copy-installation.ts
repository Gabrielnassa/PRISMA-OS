import pg from "pg";
import { pgConfig } from "../db/connection";
import type { StorageDriver } from "../storage";

/**
 * Copia uma instalação inteira (banco e arquivos) para outra vazia: mudança
 * de servidor e cópia de segurança. Usa os usuários proprietários dos dois
 * bancos e exige a mesma versão de estrutura nos dois lados.
 */

/** Dados que não fazem sentido no destino: logins abertos, controle do worker. */
const SKIP = new Set(["sessions", "login_attempts", "oauth_states", "scheduled_tasks"]);
const BATCH = 500;

const q = pg.escapeIdentifier;

async function versions(c: pg.Client): Promise<string> {
  const r = await c.query<{ v: string }>(
    "SELECT string_agg(version || ':' || checksum, ',' ORDER BY version) AS v FROM prisma_meta.schema_migrations",
  );
  return r.rows[0]?.v ?? "";
}

/** Continua a numeração automática depois do maior valor copiado. */
async function syncSequences(c: pg.Client, table: string): Promise<void> {
  const { rows } = await c.query<{ col: string; seq: string | null }>(
    `SELECT column_name AS col, pg_get_serial_sequence(quote_ident(table_name), column_name) AS seq
     FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`,
    [table],
  );
  for (const r of rows)
    if (r.seq)
      await c.query(
        `SELECT setval($1::regclass, greatest((SELECT coalesce(max(${q(r.col)}), 0) FROM ${q(table)}), 1), (SELECT count(*) > 0 FROM ${q(table)}))`,
        [r.seq],
      );
}

export async function copyDatabase(opts: {
  sourceUrl: string;
  targetUrl: string;
  sourceCa?: string;
  targetCa?: string;
  log?: (m: string) => void;
}): Promise<Record<string, number>> {
  const log = opts.log ?? (() => undefined);
  const source = new pg.Client(pgConfig(opts.sourceUrl, opts.sourceCa ?? ""));
  const target = new pg.Client(pgConfig(opts.targetUrl, opts.targetCa ?? ""));
  await source.connect();
  await target.connect();
  const counts: Record<string, number> = {};
  try {
    if ((await versions(source)) !== (await versions(target)))
      throw new Error("As duas instalações estão em versões diferentes. Atualize a de origem e tente de novo.");
    if ((await target.query("SELECT 1 FROM organizations LIMIT 1")).rowCount)
      throw new Error("O destino já tem uma agência cadastrada. A cópia só é feita para uma instalação vazia.");

    // Uma foto única da origem: nada do que mudar durante a cópia entra pela metade.
    await source.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await target.query("BEGIN");
    const tables = (
      await target.query<{ name: string }>(
        "SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename",
      )
    ).rows
      .map((r) => r.name)
      .filter((t) => !SKIP.has(t));

    // As ligações entre tabelas formam ciclos (peça e versão aprovada): saem durante a cópia e
    // voltam no fim, quando o PostgreSQL confere todas as linhas.
    const fks = (
      await target.query<{ tbl: string; name: string; def: string }>(
        `SELECT c.conrelid::regclass::text AS tbl, c.conname AS name, pg_get_constraintdef(c.oid) AS def
         FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
         WHERE c.contype = 'f' AND n.nspname = 'public' ORDER BY 1, 2`,
      )
    ).rows;
    for (const fk of fks) await target.query(`ALTER TABLE ${fk.tbl} DROP CONSTRAINT ${q(fk.name)}`);

    for (const t of tables) {
      const cols = (
        await target.query<{ name: string }>(
          `SELECT column_name AS name FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = $1 AND is_generated = 'NEVER' ORDER BY ordinal_position`,
          [t],
        )
      ).rows.map((r) => q(r.name));
      const list = cols.join(", ");
      await target.query(`ALTER TABLE ${q(t)} DISABLE TRIGGER USER`);
      await target.query(`DELETE FROM ${q(t)}`);
      // Texto JSON gerado pelo próprio PostgreSQL: datas, números e binários chegam sem perda.
      await source.query(
        `DECLARE copia NO SCROLL CURSOR FOR SELECT row_to_json(r)::text AS j FROM (SELECT ${list} FROM ${q(t)}) r`,
      );
      let total = 0;
      for (;;) {
        const { rows } = await source.query<{ j: string }>(`FETCH ${BATCH} FROM copia`);
        if (rows.length === 0) break;
        await target.query(
          `INSERT INTO ${q(t)} (${list}) OVERRIDING SYSTEM VALUE SELECT ${list} FROM json_populate_recordset(NULL::${q(t)}, $1::json)`,
          [`[${rows.map((r) => r.j).join(",")}]`],
        );
        total += rows.length;
      }
      await source.query("CLOSE copia");
      const got = await target.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${q(t)}`);
      if (got.rows[0]?.n !== total) throw new Error(`Cópia incompleta da tabela ${t}.`);
      await target.query(`ALTER TABLE ${q(t)} ENABLE TRIGGER USER`);
      await syncSequences(target, t);
      if (total) log(`${t}: ${total}`);
      counts[t] = total;
    }
    for (const fk of fks) await target.query(`ALTER TABLE ${fk.tbl} ADD CONSTRAINT ${q(fk.name)} ${fk.def}`);
    await target.query("COMMIT");
  } catch (err) {
    await target.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    await source.end();
    await target.end();
  }
  return counts;
}

export async function copyFiles(
  source: StorageDriver,
  target: StorageDriver,
  onProgress?: (copied: number) => void,
): Promise<number> {
  let copied = 0;
  const pending = new Set<Promise<void>>();
  const errors: Error[] = [];
  for await (const key of source.list()) {
    // Imagens temporárias de publicação são refeitas quando preciso.
    if (key.startsWith("publish/")) continue;
    const job: Promise<void> = (async () => {
      await target.put(key, await source.get(key));
      copied++;
      onProgress?.(copied);
    })()
      .catch((err: unknown) => {
        errors.push(new Error(`${key}: ${(err as Error).message}`));
      })
      .finally(() => pending.delete(job));
    pending.add(job);
    if (pending.size >= 4) await Promise.race(pending);
    if (errors.length) break;
  }
  await Promise.all(pending);
  if (errors[0]) throw errors[0];
  return copied;
}
