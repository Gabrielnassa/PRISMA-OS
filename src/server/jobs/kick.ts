import { env } from "../env";

/**
 * Processamento dentro do próprio site, para hospedagens que não permitem um
 * worker sempre ligado (WORKER_MODE=agendado). Quem aciona:
 * - a tarefa agendada da hospedagem, chamando /api/tarefas;
 * - cada tarefa nova que pode rodar já (gerar um texto não espera a agenda).
 * Uma execução por vez neste processo; a fila cuida da concorrência entre
 * processos (SKIP LOCKED) e retoma o que uma reinicialização interromper.
 */

/** Teto de uma rodada: abaixo dos 30 minutos que a Hostinger dá a uma tarefa agendada. */
const MAX_RUN_MS = 25 * 60_000;

let running: Promise<void> | null = null;
let again = false;

/** Começa a processar a fila em segundo plano. Retorna false se já havia uma rodada em andamento. */
export function startWorkerRun(): boolean {
  if (running) {
    // Chegou trabalho durante a rodada: confere a fila mais uma vez ao terminar.
    again = true;
    return false;
  }
  running = (async () => {
    try {
      // Importado aqui para não criar um ciclo: o worker depende da fila, que depende deste arquivo.
      const { runWorkerOnce } = await import("./worker");
      do {
        again = false;
        await runWorkerOnce({ maxMs: MAX_RUN_MS, lockTimeoutMs: env().JOB_LOCK_TIMEOUT_MS });
      } while (again);
    } catch (err) {
      console.error(JSON.stringify({ level: "error", msg: "worker.run_failed", error: (err as Error).message }));
    } finally {
      running = null;
    }
  })();
  return true;
}

/** Espera a rodada em andamento, se houver (testes e desligamento). */
export async function waitForWorkerRun(): Promise<void> {
  while (running) await running;
}

/** Aciona a fila logo depois de uma tarefa nova ser gravada (a transação ainda precisa terminar). */
export function kickWorker(delayMs = 300): void {
  if (env().WORKER_MODE !== "agendado") return;
  setTimeout(() => startWorkerRun(), delayMs).unref?.();
}
