import type { AiId } from "@/lib/ai-catalog";
import { SKILLS } from "../skills/registry";

/**
 * Tarefas que a administração pode entregar a uma IA (Integrações, "Qual IA faz
 * o quê"). Cada skill de IA do sistema é uma tarefa; as skills da agência são
 * uma só. Skills novas registradas em `SKILLS` aparecem sozinhas; chaves
 * `traffic.*` ainda não registradas também funcionam, com a ordem padrão.
 */
export interface AiTask {
  key: string;
  name: string;
  /** Ordem sugerida: vale entre as IAs conectadas, quando não há escolha salva. */
  order: readonly AiId[];
}

export const CUSTOM_TASK = "custom";
const DEFAULT_ORDER: readonly AiId[] = ["anthropic", "openai", "gemini", "muse"];
// Pautas são curtas e baratas: a reserva sugerida é a mais rápida.
const ORDERS: Record<string, readonly AiId[]> = { "planner.ideas": ["anthropic", "gemini", "openai", "muse"] };

export const AI_TASKS: AiTask[] = [
  ...SKILLS.filter((s) => s.kind === "ai").map((s) => ({
    key: s.id,
    name: s.name,
    order: ORDERS[s.id] ?? DEFAULT_ORDER,
  })),
  { key: CUSTOM_TASK, name: "Skills da agência", order: DEFAULT_ORDER },
];

/** Tarefa de uma skill (todas as `custom:<id>` são a mesma tarefa). */
export function taskForSkill(skillId: string): string {
  return skillId.startsWith("custom:") ? CUSTOM_TASK : skillId;
}

export function findAiTask(key: string): AiTask | null {
  const known = AI_TASKS.find((t) => t.key === key);
  if (known) return known;
  return /^traffic\.[a-z0-9._-]{1,70}$/.test(key) ? { key, name: `Campanhas (${key})`, order: DEFAULT_ORDER } : null;
}

export function taskOrder(key: string): readonly AiId[] {
  return findAiTask(key)?.order ?? DEFAULT_ORDER;
}
