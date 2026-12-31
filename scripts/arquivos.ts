/**
 * Cópia de segurança dos arquivos (fotos, vídeos, artes), pelo terminal.
 *
 *   npm run arquivos -- copiar      copia agora o que ainda não foi copiado
 *   npm run arquivos -- restaurar   traz da cópia o que falta no armazenamento principal
 *
 * O destino vem das variáveis BACKUP_S3_* ou BACKUP_DIR (docs/OPERATIONS.md).
 */
import { loadDotEnv } from "./load-env";

loadDotEnv();

const action = process.argv[2];
const { copyNewFiles, copyTarget, restoreFiles } = await import("../src/server/services/file-copies");
const { closePool } = await import("../src/server/db/pool");
try {
  const target = copyTarget();
  if (!target) throw new Error("Defina BACKUP_S3_* ou BACKUP_DIR antes (docs/OPERATIONS.md).");
  if (action === "copiar") {
    const r = await copyNewFiles(new Date(), 6 * 3_600_000);
    console.log(
      `${String(r.copied)} arquivos copiados. ${String(r.removed)} apagados há mais de 30 dias saíram da cópia.`,
    );
  } else if (action === "restaurar") {
    const r = await restoreFiles(target, (n) => {
      if (n % 50 === 0) console.log(`  ${n} arquivos...`);
    });
    console.log(`${r.restored} arquivos restaurados. ${r.kept} já estavam no lugar e não foram tocados.`);
  } else throw new Error("Uso: npm run arquivos -- copiar | restaurar");
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await closePool();
}
