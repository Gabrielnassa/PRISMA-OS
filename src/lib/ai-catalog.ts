/** IAs que o sistema sabe usar (dados públicos, sem chaves; servidor e navegador). */
export const AI_IDS = ["anthropic", "openai", "gemini", "muse"] as const;
export type AiId = (typeof AI_IDS)[number];

export interface AiInfo {
  /** Nome conhecido da IA, usado na interface. */
  name: string;
  company: string;
  keyEnv: string;
  modelEnv: string;
  /** Onde a pessoa cria a chave. */
  keyPage: string;
  steps: string[];
  /** Aviso que precisa ser lido antes de usar com dados de clientes. */
  warning?: string;
  models: Array<{ id: string; label: string; note: string }>;
}

export const AI_INFO: Record<AiId, AiInfo> = {
  anthropic: {
    name: "Claude",
    company: "Anthropic",
    keyEnv: "ANTHROPIC_API_KEY",
    modelEnv: "ANTHROPIC_MODEL",
    keyPage: "https://platform.claude.com/settings/keys",
    steps: [
      "Entre em platform.claude.com e adicione crédito em Billing.",
      "Em API keys, crie uma chave e copie (começa com sk-ant-).",
      "Cole aqui, salve e use Testar.",
    ],
    models: [
      { id: "claude-opus-5-6", label: "Claude Opus 5.6", note: "mais capaz" },
      { id: "claude-opus-5-5", label: "Claude Opus 5.5", note: "mesmo preço do 5.6" },
      { id: "claude-sonnet-5-6", label: "Claude Sonnet 5.6", note: "metade do preço do Opus" },
      { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", note: "o mais barato" },
    ],
  },
  openai: {
    name: "ChatGPT",
    company: "OpenAI",
    keyEnv: "OPENAI_API_KEY",
    modelEnv: "OPENAI_MODEL",
    keyPage: "https://platform.openai.com/api-keys",
    steps: [
      "Entre em platform.openai.com e adicione crédito em Billing. A assinatura do ChatGPT não inclui a API.",
      "Em API keys, crie uma chave e copie (começa com sk-).",
      "Cole aqui, salve e use Testar.",
    ],
    models: [
      { id: "gpt-6.1-sol", label: "GPT-6.1 Sol", note: "equilibrado" },
      { id: "gpt-6.1-terra", label: "GPT-6.1 Terra", note: "mais barato" },
      { id: "gpt-6-astra", label: "GPT-6 Astra", note: "mais capaz e mais caro" },
    ],
  },
  gemini: {
    name: "Gemini",
    company: "Google",
    keyEnv: "GEMINI_API_KEY",
    modelEnv: "GEMINI_MODEL",
    keyPage: "https://aistudio.google.com/api-keys",
    steps: [
      "Entre em aistudio.google.com e abra API keys.",
      "Ative a cobrança no projeto da chave, para o Google não usar o conteúdo.",
      "Crie a chave, copie, cole aqui, salve e use Testar.",
    ],
    warning:
      "No plano gratuito, o Google usa e pode ler o que é enviado. Para dados de clientes, use uma chave com cobrança ativada.",
    models: [{ id: "gemini-3.8-flash", label: "Gemini 3.8 Flash", note: "rápido e barato" }],
  },
  muse: {
    name: "Muse",
    company: "Meta",
    keyEnv: "MUSE_API_KEY",
    modelEnv: "MUSE_MODEL",
    keyPage: "https://dev.meta.ai",
    steps: [
      "Entre em dev.meta.ai e configure o pagamento.",
      "Em API keys, crie uma chave e copie (começa com LLM_ e aparece uma vez só).",
      "Cole aqui, salve e use Testar.",
    ],
    models: [{ id: "muse-spark-1.3", label: "Muse Spark 1.3", note: "rápido e barato" }],
  },
};

export function isAiId(v: string): v is AiId {
  return (AI_IDS as readonly string[]).includes(v);
}

/** Nome da IA a partir do provedor gravado nas execuções e nas tarifas. */
export function aiName(provider: string): string {
  return isAiId(provider) ? AI_INFO[provider].name : provider === "demo" ? "Demonstração" : provider;
}

/** Nome comercial do modelo; o próprio identificador quando não está na lista. */
export function aiModelLabel(model: string): string {
  for (const id of AI_IDS) {
    const m = AI_INFO[id].models.find((x) => x.id === model);
    if (m) return m.label;
  }
  return model;
}

/** IA e modelo sem repetir o nome: "Claude Opus 5.6", "ChatGPT, GPT-6.1 Sol". */
export function aiFullName(id: AiId, model: string): string {
  const label = aiModelLabel(model);
  return label.startsWith(AI_INFO[id].name) ? label : `${AI_INFO[id].name}, ${label}`;
}

/** De qual IA parece ser a chave, pelo começo dela (nulo quando não dá para saber). */
export function aiKeyOwner(key: string): AiId | null {
  if (key.startsWith("sk-ant-")) return "anthropic";
  if (key.startsWith("LLM_")) return "muse";
  if (key.startsWith("AIza")) return "gemini";
  if (key.startsWith("sk-")) return "openai";
  return null;
}
