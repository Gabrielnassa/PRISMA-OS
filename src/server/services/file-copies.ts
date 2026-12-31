import { many, maybeOne, one, systemCtx, withTx } from "../db";
import { env } from "../env";
import { LocalStorageDriver, storage, type StorageDriver } from "../storage";
import { S3StorageDriver } from "../storage/s3";

/**
 * Cópia de segurança das fotos, vídeos e artes num segundo lugar, fora do
 * armazenamento principal. O backup do banco não inclui os arquivos. Só o que é
 * novo é copiado; o que foi apagado no PRISMA sai da cópia 30 dias depois.
 */
const KEEP_DAYS = 30;
/** Uma rodada para aqui e continua na próxima: a hospedagem corta chamadas longas. */
const ROUND_MS = 4 * 60_000;
let override: StorageDriver | null | undefined;
/** Usado nos testes. */
export function setCopyTarget(d: StorageDriver | null | undefined): void {
  override = d;
}

export function copyTarget(): StorageDriver | null {
  if (override !== undefined) return override;
  const e = env();
  if (e.BACKUP_S3_ENDPOINT && e.BACKUP_S3_BUCKET && e.BACKUP_S3_KEY_ID && e.BACKUP_S3_SECRET)
    return new S3StorageDriver({
      endpoint: e.BACKUP_S3_ENDPOINT,
      region: e.BACKUP_S3_REGION,
      bucket: e.BACKUP_S3_BUCKET,
      keyId: e.BACKUP_S3_KEY_ID,
      secret: e.BACKUP_S3_SECRET,
    });
  return e.BACKUP_DIR ? new LocalStorageDriver(e.BACKUP_DIR) : null;
}

export async function copyNewFiles(now = new Date(), budgetMs = ROUND_MS): Promise<Record<string, unknown>> {
  const target = copyTarget();
  if (!target) return { configured: false };
  const source = storage();
  const deadline = Date.now() + budgetMs;
  const present = new Set<string>();
  // `publish/`: imagens temporárias, refeitas quando preciso.
  for await (const key of source.list()) if (!key.startsWith("publish/")) present.add(key);

  const known = await withTx(systemCtx("file_copies.read"), (tx) =>
    many<{ key: string; missing_since: Date | null }>(tx, "SELECT key, missing_since FROM file_copies"),
  );
  const copiedKeys = new Set(known.map((k) => k.key));
  const pending = [...present].filter((k) => !copiedKeys.has(k));
  let copied = 0;
  const failures: string[] = [];
  const queue = [...pending];
  await Promise.all(
    Array.from({ length: 3 }, async () => {
      while (queue.length && Date.now() < deadline && failures.length < 5) {
        const key = queue.shift()!;
        try {
          const data = await source.get(key);
          await target.put(key, data);
          await withTx(systemCtx("file_copies.write"), (tx) =>
            tx.query(
              `INSERT INTO file_copies (key, size, copied_at) VALUES ($1, $2, $3)
               ON CONFLICT (key) DO UPDATE SET size = excluded.size, copied_at = excluded.copied_at, missing_since = NULL`,
              [key, data.length, now.toISOString()],
            ),
          );
          copied++;
        } catch (err) {
          failures.push((err as Error).message);
        }
      }
    }),
  );

  const back = known.filter((k) => k.missing_since && present.has(k.key)).map((k) => k.key);
  const gone = known.filter((k) => !present.has(k.key)).map((k) => k.key);
  const { lost, expired } = await withTx(systemCtx("file_copies.mark"), async (tx) => {
    // Sumiu do armazenamento, mas ainda está em Arquivos: foi perda, não exclusão. A cópia fica.
    const lost = (
      await many<{ key: string }>(tx, "SELECT storage_key AS key FROM media_assets WHERE storage_key = ANY($1)", [gone])
    ).map((r) => r.key);
    await tx.query("UPDATE file_copies SET missing_since = NULL WHERE key = ANY($1) AND missing_since IS NOT NULL", [
      [...back, ...lost],
    ]);
    await tx.query(
      "UPDATE file_copies SET missing_since = $3 WHERE key = ANY($1) AND key <> ALL($2) AND missing_since IS NULL",
      [gone, lost, now.toISOString()],
    );
    return {
      lost,
      expired: await many<{ key: string }>(
        tx,
        "SELECT key FROM file_copies WHERE missing_since < $1::timestamptz - make_interval(days => $2) LIMIT 500",
        [now.toISOString(), KEEP_DAYS],
      ),
    };
  });
  let removed = 0;
  for (const { key } of expired) {
    if (Date.now() > deadline) break;
    await target.delete(key);
    await withTx(systemCtx("file_copies.remove"), (tx) => tx.query("DELETE FROM file_copies WHERE key = $1", [key]));
    removed++;
  }
  if (failures.length) throw new Error(`${copied} copiados. ${failures[0]}`);
  if (lost.length)
    throw new Error(
      `${lost.length === 1 ? "1 arquivo sumiu" : `${lost.length} arquivos sumiram`} do armazenamento principal e ${lost.length === 1 ? "continua" : "continuam"} na cópia. Para trazer de volta: npm run arquivos -- restaurar.`,
    );
  return { configured: true, copied, left: pending.length - copied, removed };
}

/** Traz de volta o que falta no armazenamento principal. Nunca substitui um arquivo que já está lá. */
export async function restoreFiles(
  target: StorageDriver,
  onProgress?: (restored: number) => void,
): Promise<{ restored: number; kept: number }> {
  const main = storage();
  const present = new Set<string>();
  for await (const key of main.list()) present.add(key);
  // O que foi apagado de propósito no PRISMA não volta. Se o banco também foi
  // restaurado e voltou a citar o arquivo, ele volta junto.
  const deleted = new Set(
    (
      await withTx(systemCtx("file_copies.read"), (tx) =>
        many<{ key: string }>(
          tx,
          "SELECT key FROM file_copies k WHERE missing_since IS NOT NULL AND NOT EXISTS (SELECT 1 FROM media_assets m WHERE m.storage_key = k.key)",
        ),
      )
    ).map((r) => r.key),
  );
  let restored = 0;
  let kept = 0;
  for await (const key of target.list()) {
    if (present.has(key)) kept++;
    else if (!deleted.has(key)) {
      await main.put(key, await target.get(key));
      restored++;
      onProgress?.(restored);
    }
  }
  return { restored, kept };
}

/** Situação para a tela de saúde. */
export async function copyHealth(): Promise<{ ok: boolean; detail: string }> {
  if (!copyTarget())
    return {
      ok: false,
      detail:
        env().STORAGE_DRIVER === "supabase"
          ? "Não configurada. O backup do Supabase não inclui fotos e vídeos. Veja docs/HOSTINGER.md, parte 5."
          : "Não configurada. Veja docs/OPERATIONS.md, Cópia dos arquivos.",
    };
  const r = await withTx(systemCtx("file_copies.health"), async (tx) => ({
    task: await maybeOne<{ last_finished_at: Date | null; last_error: string | null; late: boolean }>(
      tx,
      "SELECT last_finished_at, last_error, last_finished_at < now() - interval '26 hours' AS late FROM scheduled_tasks WHERE key = 'copia-arquivos'",
    ),
    n: (await one<{ n: number }>(tx, "SELECT count(*)::int AS n FROM file_copies WHERE missing_since IS NULL")).n,
  }));
  const when = r.task?.last_finished_at;
  if (!when) return { ok: true, detail: "Configurada. A primeira cópia começa em até uma hora." };
  if (r.task!.last_error) return { ok: false, detail: r.task!.last_error };
  const at = new Intl.DateTimeFormat("pt-BR", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "America/Sao_Paulo",
  }).format(when);
  return {
    ok: !r.task!.late,
    detail: `${r.n === 1 ? "1 arquivo copiado" : `${r.n.toLocaleString("pt-BR")} arquivos copiados`}. Última conferência: ${at}.`,
  };
}
