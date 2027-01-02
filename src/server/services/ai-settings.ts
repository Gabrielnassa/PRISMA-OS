import { AI_IDS, AI_INFO, aiKeyOwner, isAiId, type AiId } from "@/lib/ai-catalog";
import { many, userCtx, withTx } from "../db";
import type { AuthContext } from "../auth/types";
import { assertCan } from "../authz/permissions";
import { aiKeyContext, aiMode, envAi, toRoute, type RouteRow } from "../ai/connections";
import { getProvidersFor, listConnectedAis } from "../ai/gateway";
import { chooseChain, type AiRoute, type ModelRef } from "../ai/router";
import { AI_TASKS, findAiTask } from "../ai/tasks";
import type { PingResult } from "../ai/types";
import { hint, open, seal, secretsConfigured } from "../crypto/secrets";
import { ProviderNotConfiguredError, ValidationError } from "../errors";
import { audit, userActor } from "./audit";

/**
 * Chaves das IAs e escolha de qual IA faz cada tarefa. A chave definida na
 * configuração do servidor tem prioridade sobre a salva aqui, que fica
 * criptografada no banco e nunca volta para a tela (aparece só o final).
 */

export interface AiKeyStatus {
  id: AiId;
  connected: boolean;
  source: "env" | "saved" | null;
  keyHint: string | null;
  /** Modelo padrão em uso (ou que seria usado). */
  model: string;
  /** Escolhido em Integrações; nulo = o do sistema (`systemModel`). */
  savedModel: string | null;
  systemModel: string;
  updatedAt: string | null;
  /** Já houve uma resposta com esta chave; antes disso ela só está salva. */
  confirmed: boolean;
  /** O que impede ou ameaça o uso: chave ilegível ou falha da conta na última chamada. */
  problem: string | null;
}

/** Falhas que só a administração resolve (chave, crédito, acesso, modelo). */
const ACCOUNT_ERRORS = ["auth_failed", "insufficient_quota", "permission_denied", "not_found"];

export async function listAiKeys(auth: AuthContext): Promise<AiKeyStatus[]> {
  assertCan(auth.role, "integrations.manage");
  const { rows, last, tests } = await withTx(userCtx(auth.userId), async (tx) => ({
    rows: await many<{
      provider: AiId;
      key_sealed: string;
      key_hint: string;
      default_model: string | null;
      updated_at: Date;
    }>(tx, "SELECT provider, key_sealed, key_hint, default_model, updated_at FROM ai_keys WHERE organization_id = $1", [
      auth.organizationId,
    ]),
    last: await many<{ provider: string; error_code: string | null; error_message: string | null; created_at: Date }>(
      tx,
      `SELECT DISTINCT ON (provider) provider, error_code, error_message, created_at FROM ai_runs
       WHERE organization_id = $1 AND status <> 'running' AND created_at > now() - interval '30 days'
       ORDER BY provider, created_at DESC`,
      [auth.organizationId],
    ),
    tests: await many<{ provider: string; created_at: Date }>(
      tx,
      `SELECT entity_id AS provider, max(created_at) AS created_at FROM audit_logs
       WHERE organization_id = $1 AND action = 'integration.tested' AND metadata->>'ok' = 'true' GROUP BY entity_id`,
      [auth.organizationId],
    ),
  }));
  return AI_IDS.map((id) => {
    const server = envAi(id);
    const row = rows.find((r) => r.provider === id);
    const readable = row ? opens(row.key_sealed, auth.organizationId, id) : false;
    const connected = Boolean(server.apiKey) || readable;
    const run = last.find((r) => r.provider === id);
    // Uma falha anterior à troca da chave não vale mais.
    const failed =
      connected &&
      run?.error_code &&
      ACCOUNT_ERRORS.includes(run.error_code) &&
      (server.apiKey || !row || run.created_at > row.updated_at);
    const since = server.apiKey ? null : (row?.updated_at ?? null);
    const answered = [run && !run.error_code ? run : null, tests.find((t) => t.provider === id)];
    return {
      id,
      connected,
      confirmed: connected && answered.some((a) => a && (!since || a.created_at > since)),
      source: server.apiKey ? "env" : row ? "saved" : null,
      keyHint: server.apiKey ? hint(server.apiKey) : (row?.key_hint ?? null),
      model: server.apiKey ? server.model : (row?.default_model ?? server.model),
      savedModel: row?.default_model ?? null,
      systemModel: server.model,
      updatedAt: server.apiKey ? null : (row?.updated_at.toISOString() ?? null),
      problem:
        !server.apiKey && row && !readable
          ? "A chave salva não abre com a APP_SECRET_KEY atual do servidor. Salve a chave de novo."
          : failed
            ? run.error_message
            : null,
    };
  });
}

function opens(sealed: string, organizationId: string, id: AiId): boolean {
  try {
    open(sealed, aiKeyContext(organizationId, id));
    return true;
  } catch {
    return false;
  }
}

/** Modelos que podem ser escolhidos: os da lista e o definido na configuração do servidor. */
export function allowedModels(id: AiId): string[] {
  return [...new Set([envAi(id).model, ...AI_INFO[id].models.map((m) => m.id)])];
}

function assertModel(id: AiId, model: string, field: string): void {
  if (!allowedModels(id).includes(model))
    throw new ValidationError(`Modelo desconhecido do ${AI_INFO[id].name}.`, { [field]: "Escolha um da lista." });
}

function assertAi(id: string): asserts id is AiId {
  if (!isAiId(id)) throw new ValidationError("IA desconhecida.");
}

/** Salva a chave (vazia = mantém a atual) e o modelo padrão (vazio = o padrão do sistema). */
export async function saveAiKey(auth: AuthContext, id: string, raw: { key?: string; model?: string }): Promise<void> {
  assertCan(auth.role, "integrations.manage");
  assertAi(id);
  const info = AI_INFO[id];
  if (envAi(id).apiKey)
    throw new ValidationError(`A chave do ${info.name} está definida no servidor (${info.keyEnv}) e tem prioridade.`);
  const key = raw.key?.trim() || undefined;
  const model = raw.model?.trim() || null;
  if (model) assertModel(id, model, "model");
  if (key) {
    // Só caracteres que cabem num cabeçalho HTTP: acento ou espaço é sinal de texto colado errado.
    if (key.length < 20 || key.length > 500 || !/^[\x21-\x7e]+$/.test(key))
      throw new ValidationError("A chave parece incompleta. Cole a chave inteira, sem espaços.", {
        key: "Chave incompleta.",
      });
    const owner = aiKeyOwner(key);
    if (owner && owner !== id)
      throw new ValidationError(`Esta chave parece ser do ${AI_INFO[owner].name}, não do ${info.name}.`, {
        key: `Parece ser do ${AI_INFO[owner].name}.`,
      });
    if (!secretsConfigured())
      throw new ValidationError(
        "Antes, defina APP_SECRET_KEY na configuração do servidor (veja o aviso no topo de Integrações).",
      );
  }
  await withTx(userCtx(auth.userId), async (tx) => {
    if (key) {
      await tx.query(
        `INSERT INTO ai_keys (organization_id, provider, key_sealed, key_hint, default_model, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (organization_id, provider) DO UPDATE
           SET key_sealed = EXCLUDED.key_sealed, key_hint = EXCLUDED.key_hint,
               default_model = EXCLUDED.default_model, updated_by = EXCLUDED.updated_by`,
        [auth.organizationId, id, seal(key, aiKeyContext(auth.organizationId, id)), hint(key), model, auth.userId],
      );
    } else {
      const res = await tx.query(
        "UPDATE ai_keys SET default_model = $3, updated_by = $4 WHERE organization_id = $1 AND provider = $2",
        [auth.organizationId, id, model, auth.userId],
      );
      if (!res.rowCount) throw new ValidationError("Cole a chave da API.", { key: "Obrigatória." });
    }
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      action: "integration.ai_key_saved",
      entityType: "integration",
      entityId: id,
      metadata: { keyChanged: Boolean(key), model },
    });
  });
}

export async function removeAiKey(auth: AuthContext, id: string): Promise<void> {
  assertCan(auth.role, "integrations.manage");
  assertAi(id);
  await withTx(userCtx(auth.userId), async (tx) => {
    await tx.query("DELETE FROM ai_keys WHERE organization_id = $1 AND provider = $2", [auth.organizationId, id]);
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      action: "integration.ai_key_removed",
      entityType: "integration",
      entityId: id,
    });
  });
}

/** Chamada mínima real à IA com a chave conectada (custa poucos tokens). */
export async function testAiKey(auth: AuthContext, id: string): Promise<PingResult> {
  assertCan(auth.role, "integrations.test");
  assertAi(id);
  const [provider] = await getProvidersFor(auth.organizationId, [{ id }]);
  if (!provider) throw new ProviderNotConfiguredError(`O ${AI_INFO[id].name} não está conectado.`);
  const r = await provider.ping();
  await withTx(userCtx(auth.userId), (tx) =>
    audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      action: "integration.tested",
      entityType: "integration",
      entityId: id,
      metadata: { ok: r.ok, model: r.model ?? provider.model, usage: r.usage ?? null },
    }),
  );
  return r;
}

export interface AiTaskRoute {
  key: string;
  name: string;
  /** Escolha salva; nula quando a tarefa está no automático. */
  route: AiRoute | null;
  /** Quem atenderia no automático e quem atende agora: principal e reserva, só entre as conectadas. */
  auto: ModelRef[];
  current: ModelRef[];
}

/** Tarefas e a escolha de cada uma. Inclui `traffic.*` que já tenha escolha salva. */
export async function listAiRoutes(auth: AuthContext): Promise<AiTaskRoute[]> {
  const rows = await withTx(userCtx(auth.userId), (tx) =>
    many<RouteRow>(
      tx,
      "SELECT task_key, primary_provider, primary_model, fallback_provider, fallback_model FROM ai_routes WHERE organization_id = $1 ORDER BY task_key",
      [auth.organizationId],
    ),
  );
  const connected = await listConnectedAis(auth.organizationId);
  const mode = aiMode();
  const preferred = mode.mode === "real" ? mode.preferred : null;
  const extra = rows
    .filter((r) => !AI_TASKS.some((t) => t.key === r.task_key))
    .map((r) => findAiTask(r.task_key))
    .filter((t) => t !== null);
  return [...AI_TASKS, ...extra].map((t) => {
    const row = rows.find((r) => r.task_key === t.key);
    const route = row ? toRoute(row) : null;
    const chain = (r: AiRoute | null) => chooseChain({ order: t.order, preferred, connected, route: r });
    return { key: t.key, name: t.name, route, auto: chain(null), current: chain(route) };
  });
}

function assertRef(ref: { id: string; model: string | null }, field: string): void {
  assertAi(ref.id);
  if (ref.model) assertModel(ref.id, ref.model, field);
}

/** Define quem faz a tarefa; `null` volta para a escolha automática. */
export async function saveAiRoute(auth: AuthContext, task: string, route: AiRoute | null): Promise<void> {
  assertCan(auth.role, "integrations.manage");
  if (!findAiTask(task)) throw new ValidationError("Tarefa desconhecida.");
  if (route) {
    assertRef(route.primary, "primary");
    if (route.fallback) {
      assertRef(route.fallback, "fallback");
      if (route.fallback.id === route.primary.id)
        throw new ValidationError("A reserva precisa ser outra IA: ela assume quando a principal cai.", {
          fallback: "Escolha outra IA.",
        });
    }
  }
  await withTx(userCtx(auth.userId), async (tx) => {
    if (!route) {
      await tx.query("DELETE FROM ai_routes WHERE organization_id = $1 AND task_key = $2", [auth.organizationId, task]);
    } else {
      await tx.query(
        `INSERT INTO ai_routes (organization_id, task_key, primary_provider, primary_model, fallback_provider, fallback_model, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (organization_id, task_key) DO UPDATE
           SET primary_provider = EXCLUDED.primary_provider, primary_model = EXCLUDED.primary_model,
               fallback_provider = EXCLUDED.fallback_provider, fallback_model = EXCLUDED.fallback_model,
               updated_by = EXCLUDED.updated_by`,
        [
          auth.organizationId,
          task,
          route.primary.id,
          route.primary.model,
          route.fallback?.id ?? null,
          route.fallback?.model ?? null,
          auth.userId,
        ],
      );
    }
    await audit(tx, userActor(auth), {
      organizationId: auth.organizationId,
      action: "integration.ai_route_saved",
      entityType: "ai_route",
      entityId: task,
      metadata: route
        ? {
            primary: route.primary.id,
            primaryModel: route.primary.model,
            fallback: route.fallback?.id ?? null,
            fallbackModel: route.fallback?.model ?? null,
          }
        : { automatic: true },
    });
  });
}
