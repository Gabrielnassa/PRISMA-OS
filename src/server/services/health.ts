import { one, systemCtx, withTx } from "../db";
import { storage } from "../storage";
import { providerStatus } from "../ai/gateway";
import { env } from "../env";
import { lastPulse } from "../jobs/schedules";
import { startupState } from "../ops/startup";
import { copyHealth } from "./file-copies";
import { svgToPng } from "../render/engine";

export interface HealthCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export const COPY_CHECK = "Cópia dos arquivos";
export const AI_CHECK = "Provedor de IA";

let rendererOk: boolean | null = null;

/** Desenha um quadrado: confirma que os componentes de imagem funcionam nesta hospedagem. */
function rendererCheck(): HealthCheck {
  const name = "Geração de artes";
  try {
    rendererOk ??=
      svgToPng('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8"/></svg>', 8)
        .length > 50;
    return { name, ok: rendererOk, detail: rendererOk ? "Componentes de imagem funcionando." : "Imagem vazia." };
  } catch (err) {
    return { name, ok: false, detail: `Os componentes de imagem não rodam aqui: ${(err as Error).message}` };
  }
}

const minutesSince = (d: Date) => Math.floor((Date.now() - d.getTime()) / 60_000);

/**
 * Verificações operacionais sem expor segredos (usadas por /api/health e
 * Integrações). Com a organização, a IA considera também as chaves salvas nela.
 */
export async function healthChecks(
  organizationId: string | null = null,
): Promise<{ ok: boolean; checks: HealthCheck[] }> {
  const checks: HealthCheck[] = [];
  const scheduled = env().WORKER_MODE === "agendado";
  // Com tarefa agendada, o que tem hora marcada pode esperar até a próxima chamada.
  const lateAfter = scheduled ? 15 : 2;
  const startup = startupState();
  if (startup) checks.push({ name: "Atualização do banco", ok: startup.status === "ok", detail: startup.detail });
  try {
    const started = Date.now();
    const db = await withTx(systemCtx("health"), (tx) =>
      one<{ bypass: boolean; owns: boolean; version: string; stale: number }>(
        tx,
        `SELECT r.rolbypassrls AS bypass,
                EXISTS (SELECT 1 FROM pg_tables t WHERE t.schemaname = 'public' AND t.tableowner = current_user) AS owns,
                current_setting('server_version') AS version,
                (SELECT count(*)::int FROM jobs WHERE status = 'queued' AND run_after < now() - make_interval(mins => $1)) AS stale
         FROM pg_roles r WHERE r.rolname = current_user`,
        [lateAfter],
      ),
    );
    checks.push({
      name: "Banco de dados",
      ok: true,
      detail: `PostgreSQL ${db.version} respondeu em ${Date.now() - started} ms.`,
    });
    const rlsOk = !db.bypass && !db.owns;
    checks.push({
      name: "Isolamento (RLS)",
      ok: rlsOk,
      detail: rlsOk
        ? "A conexão da aplicação está sujeita às políticas de RLS."
        : "A conexão da aplicação é dona das tabelas ou ignora RLS. Use um usuário de login separado.",
    });
    const waiting = db.stale === 1 ? "1 tarefa aguarda" : `${db.stale} tarefas aguardam`;
    const pulse = scheduled ? await lastPulse() : null;
    const silent = scheduled && (!pulse || minutesSince(pulse) > 60);
    checks.push({
      name: "Worker de tarefas",
      ok: db.stale === 0 && !silent,
      detail: silent
        ? `${pulse ? `A tarefa agendada não chama o sistema há ${minutesSince(pulse)} minutos` : "A tarefa agendada ainda não chamou o sistema"}. Confira o Cron Job na hospedagem (docs/HOSTINGER.md).`
        : db.stale === 0
          ? "Nenhuma tarefa atrasada na fila."
          : `${waiting} há mais de ${lateAfter} minutos. Confira se o processamento em segundo plano está ligado.`,
    });
  } catch (err) {
    checks.push({ name: "Banco de dados", ok: false, detail: `Falha de conexão: ${(err as Error).message}` });
  }
  try {
    const st = await storage().healthCheck();
    checks.push({ name: `Armazenamento (${storage().name})`, ok: st.ok, detail: st.detail });
  } catch (err) {
    checks.push({ name: "Armazenamento", ok: false, detail: (err as Error).message });
  }
  try {
    checks.push({ name: COPY_CHECK, ...(await copyHealth()) });
  } catch (err) {
    checks.push({ name: COPY_CHECK, ok: false, detail: (err as Error).message });
  }
  checks.push(rendererCheck());
  const ai = await providerStatus(organizationId);
  checks.push({ name: AI_CHECK, ok: ai.configured && !ai.isDemo, detail: ai.detail });
  return { ok: checks.filter((c) => c.name !== AI_CHECK && c.name !== COPY_CHECK).every((c) => c.ok), checks };
}
