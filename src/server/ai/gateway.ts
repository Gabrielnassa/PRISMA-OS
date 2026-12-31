import { AI_INFO, aiName, type AiId } from "@/lib/ai-catalog";
import { env } from "../env";
import { aiMode, loadAiSetup, type AiConnection, type AiSetup } from "./connections";
import { AnthropicProvider } from "./providers/anthropic";
import { DemoProvider } from "./providers/demo";
import { GeminiProvider } from "./providers/gemini";
import { MUSE_API, OpenAiProvider } from "./providers/openai";
import { chooseChain, type ModelRef } from "./router";
import { taskOrder } from "./tasks";
import type { AiProvider, ProviderStatus } from "./types";

/**
 * Camada única de acesso a provedores de IA. Nenhum outro módulo instancia
 * provedores nem lê chaves; trocar ou adicionar IAs acontece aqui.
 */

let override: AiProvider | null | undefined;
let fetchOverride: typeof fetch | undefined;

/** Só para testes: um provedor no lugar de todos (`null` = nenhuma IA conectada). */
export function setProviderOverride(p: AiProvider | null | undefined): void {
  override = p;
}

/** Só para testes: rede simulada para os provedores de verdade. */
export function setAiFetchOverride(f: typeof fetch | undefined): void {
  fetchOverride = f;
}

/** Rede usada nas chamadas de imagem e vídeo (a mesma troca dos testes). */
export function aiFetch(): typeof fetch | undefined {
  return fetchOverride;
}

function build(c: AiConnection, model: string): AiProvider {
  const e = env();
  const common = {
    apiKey: c.apiKey,
    model,
    timeoutMs: e.AI_TIMEOUT_MS,
    ...(fetchOverride ? { fetch: fetchOverride } : {}),
  };
  switch (c.id) {
    case "anthropic":
      return new AnthropicProvider({
        ...common,
        effort: e.ANTHROPIC_EFFORT,
        fallbacks: e.ANTHROPIC_FALLBACKS === "default",
      });
    case "openai":
      return new OpenAiProvider({ ...common, effort: e.OPENAI_EFFORT });
    case "muse":
      return new OpenAiProvider({ ...common, api: MUSE_API });
    case "gemini":
      return new GeminiProvider(common);
  }
}

async function resolve(
  organizationId: string | null,
  task: string,
): Promise<{ chain: AiProvider[]; setup: AiSetup | null }> {
  if (override !== undefined) return { chain: override ? [override] : [], setup: null };
  const mode = aiMode();
  if (mode.mode === "demo") return { chain: [new DemoProvider()], setup: null };
  if (mode.mode === "off") return { chain: [], setup: null };
  const setup = await loadAiSetup(organizationId, task);
  const chain = chooseChain({
    order: taskOrder(task),
    preferred: mode.preferred,
    connected: setup.connections,
    route: setup.route,
  }).map((ref) =>
    build(
      setup.connections.find((c) => c.id === ref.id)!,
      ref.model,
    ),
  );
  return { chain, setup };
}

/**
 * Provedores que atendem a tarefa nesta organização, na ordem de uso: a
 * principal e, se houver, a reserva. Vazio quando não há IA conectada. Consulta
 * o banco: chame fora de transação. Sem organização, só a configuração do servidor.
 */
export async function getProviderChain(organizationId: string | null, task: string): Promise<AiProvider[]> {
  return (await resolve(organizationId, task)).chain;
}

/** Provedor principal da tarefa, ou `null` sem IA conectada. */
export async function getProvider(organizationId: string | null, task: string): Promise<AiProvider | null> {
  return (await getProviderChain(organizationId, task))[0] ?? null;
}

/** Provedores de modelos escolhidos (comparação e teste de chave), na ordem pedida; `null` para IA sem chave. */
export async function getProvidersFor(
  organizationId: string,
  refs: Array<{ id: AiId; model?: string }>,
): Promise<Array<AiProvider | null>> {
  const { connections } = await loadAiSetup(organizationId);
  return refs.map((ref) => {
    const c = connections.find((x) => x.id === ref.id);
    return c ? build(c, ref.model ?? c.model) : null;
  });
}

/** IAs conectadas da organização com o modelo padrão de cada uma (sem as chaves). */
export async function listConnectedAis(
  organizationId: string,
): Promise<Array<ModelRef & { name: string; source: "env" | "saved" }>> {
  const { connections } = await loadAiSetup(organizationId);
  return connections.map((c) => ({ id: c.id, name: AI_INFO[c.id].name, model: c.model, source: c.source }));
}

/** Situação da IA para a interface. `task`: a tarefa da tela (padrão: textos das peças). */
export async function providerStatus(
  organizationId: string | null,
  task = "copywriter.social",
): Promise<ProviderStatus> {
  const { chain, setup } = await resolve(organizationId, task);
  const p = chain[0];
  const connected = setup?.connections.length ?? 0;
  if (p) {
    return {
      configured: true,
      provider: p.id,
      label: p.label,
      model: p.model,
      isDemo: p.isDemo,
      connected,
      detail: p.isDemo
        ? "Modo de demonstração: textos montados a partir do briefing, sem IA."
        : connected > 1
          ? `Conectadas: ${setup!.connections.map((c) => AI_INFO[c.id].name).join(", ")}. Textos das peças: ${p.model}${chain[1] ? `, com ${aiName(chain[1].id)} de reserva` : ""}.`
          : detailOf(p),
    };
  }
  return {
    configured: false,
    provider: env().AI_PROVIDER ?? "none",
    label: "Não configurado",
    model: null,
    isDemo: false,
    connected,
    detail: missingDetail(setup?.unreadable ?? []),
  };
}

function detailOf(p: AiProvider): string {
  const e = env();
  const effort = (value: string | undefined, name: string) =>
    value ? `esforço fixo em ${value} (${name})` : "esforço definido por skill";
  switch (p.id) {
    case "openai":
      return `Modelo ${p.model}, ${effort(e.OPENAI_EFFORT, "OPENAI_EFFORT")}. Respostas não ficam guardadas na conta da OpenAI.`;
    case "anthropic":
      return `Modelo ${p.model}, ${effort(e.ANTHROPIC_EFFORT, "ANTHROPIC_EFFORT")}, fallback do servidor ${e.ANTHROPIC_FALLBACKS === "default" ? "ativado" : "desativado"}.`;
    default:
      return `Modelo ${p.model}, esforço definido por skill. O sistema pede para não guardar as respostas na conta do provedor.`;
  }
}

function missingDetail(unreadable: AiId[]): string {
  const chosen = env().AI_PROVIDER;
  if (chosen === "none") return "A IA está desligada na configuração do servidor (AI_PROVIDER=none).";
  if (chosen === "demo" && env().NODE_ENV === "production")
    return "O provedor de demonstração é bloqueado em produção.";
  if (unreadable.length)
    return `A chave salva de ${unreadable.map((id) => AI_INFO[id].name).join(", ")} não abre com a APP_SECRET_KEY atual. Salve a chave de novo em Integrações.`;
  if (chosen && chosen !== "demo")
    return `AI_PROVIDER=${chosen}, mas ${AI_INFO[chosen].keyEnv} não está definida e não há chave salva em Integrações.`;
  return "Nenhuma IA conectada. Salve uma chave em Integrações ou defina-a na configuração do servidor.";
}
