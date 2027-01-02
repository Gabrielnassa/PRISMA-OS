import { maybeOne, systemCtx, withTx } from "../db";
import { dailyAt, everyMinutes } from "@/lib/schedule-time";
import { checkAlerts } from "../services/alerts";
import { runMaintenance } from "../services/maintenance";
import { enqueueDueAdsSyncs } from "../services/ads-sync";
import { enqueueDueSeoSyncs } from "../services/seo";
import { sendDigests } from "../services/digest";
import { syncDueCompetitors } from "../services/competitors";
import { runFinance } from "../services/finance";
import { copyNewFiles } from "../services/file-copies";
import { syncFollowers } from "../services/followers";
import { syncDuePostHistory } from "../services/best-time";

/**
 * Tarefas recorrentes. Cada uma diz quando roda de novo; o estado fica em
 * `scheduled_tasks`, então dois workers nunca executam a mesma ao mesmo tempo
 * e uma parada do servidor só atrasa a próxima execução.
 */
export interface ScheduledTask {
  key: string;
  /** Próxima execução, calculada ao terminar (ou ao cadastrar, se `startNow` for falso). */
  next: (now: Date) => Date;
  /** Na primeira vez, roda já em vez de esperar o próximo horário. */
  startNow?: boolean;
  run: (now: Date) => Promise<Record<string, unknown>>;
}

export const SCHEDULED_TASKS: ScheduledTask[] = [
  { key: "manutencao", next: everyMinutes(60), startNow: true, run: () => runMaintenance() },
  {
    key: "campanhas",
    next: everyMinutes(15),
    startNow: true,
    run: async (now) => ({ enqueued: await enqueueDueAdsSyncs(now) }),
  },
  {
    key: "seo",
    next: everyMinutes(60),
    startNow: true,
    run: async (now) => ({ enqueued: await enqueueDueSeoSyncs(now) }),
  },
  { key: "historico-posts", next: everyMinutes(60), startNow: true, run: (now) => syncDuePostHistory(now) },
  { key: "seguidores", next: everyMinutes(60), startNow: true, run: (now) => syncFollowers(now) },
  { key: "concorrentes", next: everyMinutes(60), startNow: true, run: (now) => syncDueCompetitors(now) },
  { key: "copia-arquivos", next: everyMinutes(60), startNow: true, run: (now) => copyNewFiles(now) },
  { key: "financeiro", next: dailyAt(6, 40), startNow: true, run: (now) => runFinance(now) },
  { key: "resumo", next: dailyAt(7, 30), run: (now) => sendDigests(now) },
  // Por último: vê também as falhas das tarefas desta rodada.
  { key: "alertas", next: everyMinutes(15), startNow: true, run: (now) => checkAlerts(now) },
];

/** Uma execução interrompida libera a tarefa depois deste prazo. */
const LOCK_MINUTES = 30;
/** Após uma falha, tenta de novo em 10 minutos (ou antes, se o horário normal chegar primeiro). */
const RETRY_MINUTES = 10;

export interface TaskOutcome {
  key: string;
  ok: boolean;
  result?: Record<string, unknown>;
  error?: string;
}

export async function runDueTasks(now = new Date(), tasks = SCHEDULED_TASKS): Promise<TaskOutcome[]> {
  const out: TaskOutcome[] = [];
  for (const task of tasks) {
    const claimed = await withTx(systemCtx("schedules.claim"), async (tx) => {
      await tx.query("INSERT INTO scheduled_tasks (key, next_run_at) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING", [
        task.key,
        (task.startNow ? now : task.next(now)).toISOString(),
      ]);
      return maybeOne<{ key: string }>(
        tx,
        `UPDATE scheduled_tasks SET locked_until = $2::timestamptz + make_interval(mins => $3), last_started_at = $2
         WHERE key = $1 AND next_run_at <= $2 AND (locked_until IS NULL OR locked_until < $2) RETURNING key`,
        [task.key, now.toISOString(), LOCK_MINUTES],
      );
    });
    if (!claimed) continue;
    let outcome: TaskOutcome;
    try {
      outcome = { key: task.key, ok: true, result: await task.run(now) };
    } catch (err) {
      outcome = { key: task.key, ok: false, error: (err as Error).message.slice(0, 1000) };
    }
    const normal = task.next(now);
    const retry = everyMinutes(RETRY_MINUTES)(now);
    const next = outcome.ok || normal < retry ? normal : retry;
    await withTx(systemCtx("schedules.finish"), (tx) =>
      tx.query(
        `UPDATE scheduled_tasks SET next_run_at = $2, locked_until = NULL, last_finished_at = now(), last_error = $3,
           last_result = coalesce($4, last_result) WHERE key = $1`,
        [task.key, next.toISOString(), outcome.error ?? null, outcome.result ? JSON.stringify(outcome.result) : null],
      ),
    );
    out.push(outcome);
  }
  return out;
}

const PULSE = "worker.pulso";

/** Marca que o processamento em segundo plano está vivo (a tela de saúde lê isto). */
export async function recordPulse(): Promise<void> {
  await withTx(systemCtx("schedules.pulse"), (tx) =>
    tx.query(
      `INSERT INTO scheduled_tasks (key, next_run_at, last_started_at) VALUES ($1, 'infinity', now())
       ON CONFLICT (key) DO UPDATE SET last_started_at = now()`,
      [PULSE],
    ),
  );
}

export async function lastPulse(): Promise<Date | null> {
  const row = await withTx(systemCtx("schedules.pulse"), (tx) =>
    maybeOne<{ last_started_at: Date | null }>(tx, "SELECT last_started_at FROM scheduled_tasks WHERE key = $1", [
      PULSE,
    ]),
  );
  return row?.last_started_at ?? null;
}
