import { AI_IDS, type AiId } from "@/lib/ai-catalog";
import { many, maybeOne, systemCtx, withTx } from "../db";
import { open } from "../crypto/secrets";
import { env } from "../env";
import type { AiRoute } from "./router";

/** Uma IA com chave: definida no servidor ou salva em Integrações. Uso interno: contém a chave. */
export interface AiConnection {
  id: AiId;
  source: "env" | "saved";
  apiKey: string;
  model: string;
}

/** Contexto que amarra a chave criptografada à organização e à IA. */
export const aiKeyContext = (organizationId: string, provider: AiId) => `ai:${organizationId}:${provider}`;

/** Chave (se houver) e modelo padrão de cada IA na configuração do servidor. */
export function envAi(id: AiId): { apiKey: string | undefined; model: string } {
  const e = env();
  switch (id) {
    case "anthropic":
      return { apiKey: e.ANTHROPIC_API_KEY, model: e.ANTHROPIC_MODEL };
    case "openai":
      return { apiKey: e.OPENAI_API_KEY, model: e.OPENAI_MODEL };
    case "gemini":
      return { apiKey: e.GEMINI_API_KEY, model: e.GEMINI_MODEL };
    case "muse":
      return { apiKey: e.MUSE_API_KEY, model: e.MUSE_MODEL };
  }
}

/** Como a IA funciona neste servidor: de verdade, em demonstração (só fora de produção) ou desligada. */
export function aiMode(): { mode: "real"; preferred: AiId | null } | { mode: "demo" } | { mode: "off" } {
  const e = env();
  if (e.AI_PROVIDER === "none") return { mode: "off" };
  if (e.AI_PROVIDER === "demo") return { mode: e.NODE_ENV === "production" ? "off" : "demo" };
  return { mode: "real", preferred: e.AI_PROVIDER ?? null };
}

export interface AiSetup {
  connections: AiConnection[];
  /** Chaves salvas que não abrem com a APP_SECRET_KEY atual (precisam ser salvas de novo). */
  unreadable: AiId[];
  route: AiRoute | null;
}

/**
 * IAs conectadas da organização e a escolha salva para a tarefa. Lê em contexto
 * de sistema (a RLS só mostra as chaves à administração); quem chama já
 * autorizou a pessoa. Sem organização, vale só a configuração do servidor.
 */
export async function loadAiSetup(organizationId: string | null, task?: string): Promise<AiSetup> {
  const { rows, route } = organizationId
    ? await withTx(systemCtx("ai.setup"), async (tx) => ({
        rows: await many<{ provider: AiId; key_sealed: string; default_model: string | null }>(
          tx,
          "SELECT provider, key_sealed, default_model FROM ai_keys WHERE organization_id = $1",
          [organizationId],
        ),
        route: task
          ? await maybeOne<RouteRow>(
              tx,
              "SELECT task_key, primary_provider, primary_model, fallback_provider, fallback_model FROM ai_routes WHERE organization_id = $1 AND task_key = $2",
              [organizationId, task],
            )
          : null,
      }))
    : { rows: [], route: null };
  const connections: AiConnection[] = [];
  const unreadable: AiId[] = [];
  for (const id of AI_IDS) {
    const server = envAi(id);
    if (server.apiKey) {
      connections.push({ id, source: "env", apiKey: server.apiKey, model: server.model });
      continue;
    }
    const row = rows.find((r) => r.provider === id);
    if (!row) continue;
    try {
      const apiKey = open(row.key_sealed, aiKeyContext(organizationId!, id));
      connections.push({ id, source: "saved", apiKey, model: row.default_model ?? server.model });
    } catch {
      unreadable.push(id);
    }
  }
  return { connections, unreadable, route: route ? toRoute(route) : null };
}

export interface RouteRow {
  task_key: string;
  primary_provider: AiId;
  primary_model: string | null;
  fallback_provider: AiId | null;
  fallback_model: string | null;
}

export function toRoute(r: RouteRow): AiRoute {
  return {
    primary: { id: r.primary_provider, model: r.primary_model },
    fallback: r.fallback_provider ? { id: r.fallback_provider, model: r.fallback_model } : null,
  };
}
