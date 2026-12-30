/**
 * O que cada campanha busca. A Meta devolve dezenas de "ações"; aqui a meta de
 * otimização do conjunto escolhe UMA delas como resultado, como no Gerenciador
 * de Anúncios. Ações que se sobrepõem (ex.: "lead" já soma os leads do
 * formulário e do site) nunca são somadas: vale a primeira da lista que existir.
 */

export const RESULT_TYPES = [
  "purchase",
  "lead",
  "conversation",
  "registration",
  "landing_page_view",
  "link_click",
  "engagement",
  "video_view",
  "app_install",
  "impressions",
] as const;
export type ResultType = (typeof RESULT_TYPES)[number];

export const RESULT_LABELS: Record<ResultType, { one: string; many: string }> = {
  purchase: { one: "compra", many: "compras" },
  lead: { one: "lead", many: "leads" },
  conversation: { one: "conversa", many: "conversas" },
  registration: { one: "cadastro", many: "cadastros" },
  landing_page_view: { one: "visita à página", many: "visitas à página" },
  link_click: { one: "clique no link", many: "cliques no link" },
  engagement: { one: "engajamento", many: "engajamentos" },
  video_view: { one: "vídeo assistido", many: "vídeos assistidos" },
  app_install: { one: "instalação", many: "instalações" },
  impressions: { one: "mil impressões", many: "mil impressões" },
};

export function isResultType(v: unknown): v is ResultType {
  return typeof v === "string" && (RESULT_TYPES as readonly string[]).includes(v);
}

/** Resultados que acontecem depois do clique: só neles a página e o atendimento explicam a queda. */
export const AFTER_CLICK: readonly ResultType[] = ["purchase", "lead", "conversation", "registration"];

/** Campanhas de alcance e de vídeo não são feitas para clique: CTR baixo nelas é normal. */
export const NOT_CLICK_BASED: readonly ResultType[] = ["impressions", "video_view", "engagement"];

/** "CPL" quando o resultado é lead; "CPA" nos demais. */
export function costLabel(type: ResultType): "CPL" | "CPA" {
  return type === "lead" ? "CPL" : "CPA";
}

export function resultCount(n: number, type: ResultType): string {
  const l = RESULT_LABELS[type];
  return `${new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 }).format(n)} ${n === 1 ? l.one : l.many}`;
}

const ACTIONS: Record<Exclude<ResultType, "impressions" | "link_click" | "video_view">, string[]> = {
  purchase: ["omni_purchase", "purchase", "offsite_conversion.fb_pixel_purchase", "onsite_web_purchase"],
  lead: ["lead", "onsite_conversion.lead_grouped", "offsite_conversion.fb_pixel_lead", "leadgen_grouped"],
  conversation: [
    "onsite_conversion.messaging_conversation_started_7d",
    "onsite_conversion.total_messaging_connection",
    "onsite_conversion.messaging_first_reply",
  ],
  registration: [
    "omni_complete_registration",
    "complete_registration",
    "offsite_conversion.fb_pixel_complete_registration",
  ],
  landing_page_view: ["omni_landing_page_view", "landing_page_view"],
  engagement: ["post_engagement", "page_engagement"],
  app_install: ["omni_app_install", "mobile_app_install", "app_install"],
};

type ActionMap = Record<string, number>;

const first = (map: ActionMap, keys: string[]): number => {
  for (const k of keys) if (typeof map[k] === "number") return map[k];
  return 0;
};

export function countResults(
  type: ResultType,
  m: { actions: ActionMap; impressions: number; linkClicks: number; thruplays: number },
): number {
  if (type === "impressions") return m.impressions / 1000;
  if (type === "link_click") return m.linkClicks;
  if (type === "video_view") return m.thruplays;
  return first(m.actions, ACTIONS[type]);
}

export const purchaseValue = (values: ActionMap): number => first(values, ACTIONS.purchase);
export const landingPageViews = (actions: ActionMap): number => first(actions, ACTIONS.landing_page_view);

const BY_GOAL: Record<string, ResultType> = {
  LEAD_GENERATION: "lead",
  QUALITY_LEAD: "lead",
  CONVERSATIONS: "conversation",
  MESSAGING_APPOINTMENT_CONVERSION: "conversation",
  MESSAGING_DEEP_CONVERSATION_AND_FOLLOW: "conversation",
  MESSAGING_PURCHASE_CONVERSION: "purchase",
  VALUE: "purchase",
  LANDING_PAGE_VIEWS: "landing_page_view",
  LINK_CLICKS: "link_click",
  THRUPLAY: "video_view",
  TWO_SECOND_CONTINUOUS_VIDEO_VIEWS: "video_view",
  POST_ENGAGEMENT: "engagement",
  PAGE_LIKES: "engagement",
  PROFILE_VISIT: "link_click",
  VISIT_INSTAGRAM_PROFILE: "link_click",
  PROFILE_AND_PAGE_ENGAGEMENT: "engagement",
  APP_INSTALLS: "app_install",
  APP_INSTALLS_AND_OFFSITE_CONVERSIONS: "app_install",
  REACH: "impressions",
  IMPRESSIONS: "impressions",
  AD_RECALL_LIFT: "impressions",
};

const BY_EVENT: Record<string, ResultType> = {
  PURCHASE: "purchase",
  LEAD: "lead",
  COMPLETE_REGISTRATION: "registration",
  CONTENT_VIEW: "landing_page_view",
};

const BY_OBJECTIVE: Record<string, ResultType> = {
  OUTCOME_SALES: "purchase",
  OUTCOME_LEADS: "lead",
  OUTCOME_TRAFFIC: "link_click",
  OUTCOME_ENGAGEMENT: "engagement",
  OUTCOME_AWARENESS: "impressions",
  OUTCOME_APP_PROMOTION: "app_install",
  CONVERSIONS: "purchase",
  PRODUCT_CATALOG_SALES: "purchase",
  LEAD_GENERATION: "lead",
  MESSAGES: "conversation",
  LINK_CLICKS: "link_click",
  VIDEO_VIEWS: "video_view",
  POST_ENGAGEMENT: "engagement",
  REACH: "impressions",
  BRAND_AWARENESS: "impressions",
  APP_INSTALLS: "app_install",
};

/** Resultado de um conjunto: meta de otimização, evento do pixel e, por fim, o objetivo da campanha. */
export function resultTypeFor(o: {
  optimizationGoal?: string | null;
  customEvent?: string | null;
  objective?: string | null;
}): ResultType {
  const goal = o.optimizationGoal ? BY_GOAL[o.optimizationGoal] : undefined;
  if (goal) return goal;
  const event = o.customEvent ? BY_EVENT[o.customEvent] : undefined;
  if (event) return event;
  return (o.objective ? BY_OBJECTIVE[o.objective] : undefined) ?? "link_click";
}

export const OBJECTIVE_LABELS: Record<string, string> = {
  OUTCOME_SALES: "Vendas",
  OUTCOME_LEADS: "Cadastros",
  OUTCOME_TRAFFIC: "Tráfego",
  OUTCOME_ENGAGEMENT: "Engajamento",
  OUTCOME_AWARENESS: "Reconhecimento",
  OUTCOME_APP_PROMOTION: "Promoção do app",
  CONVERSIONS: "Conversões",
  LEAD_GENERATION: "Cadastros",
  MESSAGES: "Mensagens",
  LINK_CLICKS: "Tráfego",
  VIDEO_VIEWS: "Vídeo",
  POST_ENGAGEMENT: "Engajamento",
  REACH: "Alcance",
  BRAND_AWARENESS: "Reconhecimento",
};

/** Não aparecem mais na lista da Meta: arquivadas ou excluídas lá. */
export const REMOVED_STATUS = "REMOVED";

export const DELIVERY_LABELS: Record<string, string> = {
  ACTIVE: "Ativa",
  PAUSED: "Pausada",
  CAMPAIGN_PAUSED: "Campanha pausada",
  ADSET_PAUSED: "Conjunto pausado",
  IN_PROCESS: "Em processamento",
  WITH_ISSUES: "Com problema",
  PENDING_REVIEW: "Em análise",
  DISAPPROVED: "Recusado",
  PREAPPROVED: "Pré-aprovado",
  PENDING_BILLING_INFO: "Falta pagamento",
  ARCHIVED: "Arquivada",
  DELETED: "Excluída",
  [REMOVED_STATUS]: "Arquivada ou excluída",
};

export function deliveryLabel(status: string | null): string {
  return status ? (DELIVERY_LABELS[status] ?? status) : "Sem situação";
}

/** Moedas sem centavos na API da Meta: o orçamento já vem na unidade cheia. */
const WHOLE_UNIT = new Set(["CLP", "COP", "CRC", "HUF", "ISK", "IDR", "JPY", "KRW", "PYG", "TWD", "VND"]);

/** Valor na moeda → orçamento para a API (menor unidade, inteiro). */
export function budgetToApi(value: number, currency: string): number {
  return Math.round(WHOLE_UNIT.has(currency) ? value : value * 100);
}

/** Orçamento da API (menor unidade da moeda, em texto) → valor na moeda. */
export function budgetFromApi(raw: string | number | null | undefined, currency: string): number | null {
  const n = Number(raw ?? 0);
  if (!Number.isFinite(n) || n <= 0) return null;
  return WHOLE_UNIT.has(currency) ? n : n / 100;
}
