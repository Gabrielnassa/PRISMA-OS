import type { ResultType } from "@/lib/ads/results";
import { capitalize, PLATFORM_INFO, type AdPlatform } from "@/lib/ads/platforms";
import { IntegrationError } from "../errors";

/**
 * O que a leitura de campanhas precisa de cada plataforma. A Meta, o Google e
 * o TikTok entregam os números de jeitos diferentes; cada cliente traduz para
 * estas formas e a leitura (ads-sync.ts) é uma só.
 */

export type AdLevel = "campaign" | "adset" | "ad";

export interface DateRange {
  since: string;
  until: string;
}

export interface Page<T> {
  rows: T[];
  /** Cursor da próxima página; nulo quando acabou. */
  after: string | null;
}

export interface AdAccountInfo {
  /** Número da conta na plataforma (na Meta, sem o prefixo act_). */
  id: string;
  name: string;
  currency: string;
  timezone: string;
  /** 1 = ativa. */
  status: number;
  business: string | null;
  /** Google: conta de administrador por onde o acesso passa. */
  via?: string | null;
}

export interface EntityInfo {
  id: string;
  parentId: string | null;
  name: string;
  status: string | null;
  /** Nos mesmos nomes da Meta (ACTIVE, PAUSED, WITH_ISSUES...), traduzidos por cada cliente. */
  effectiveStatus: string | null;
  objective: string | null;
  optimizationGoal: string | null;
  customEvent: string | null;
  /** O que a campanha busca, quando a plataforma permite saber sem as regras de resultTypeFor. */
  resultType?: ResultType;
  /** Na menor unidade da moeda; com `budgetsInUnits` no leitor, já na moeda. */
  dailyBudget: string | null;
  lifetimeBudget: string | null;
  startsAt: string | null;
  endsAt: string | null;
  learningStage: string | null;
  learningResults: number | null;
  thumbnailUrl: string | null;
  creativeTitle: string | null;
  creativeBody: string | null;
}

export interface InsightRow {
  entityId: string;
  /** Nome e pai que vieram na linha: cobrem campanhas arquivadas, fora da listagem. */
  name: string;
  parentId: string | null;
  /** Só no nível de campanha. */
  objective: string | null;
  since: string;
  until: string;
  spend: number;
  impressions: number;
  reach: number;
  frequency: number;
  clicks: number;
  linkClicks: number;
  video3s: number;
  thruplays: number;
  actions: Record<string, number>;
  values: Record<string, number>;
  /** Pesquisa do Google: parte das buscas em que apareceu e o que perdeu (0 a 1). */
  search?: { share: number | null; lostBudget: number | null; lostRank: number | null };
}

export interface SearchTermRow {
  campaignId: string;
  term: string;
  status: string;
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number;
  conversionValue: number;
}

export interface AdsReader {
  /** Dias que cabem numa consulta direta; acima disso, relatório assíncrono (se houver). */
  readonly directDays: number;
  /** As verbas vêm em reais (ou na moeda da conta), não em centavos. */
  readonly budgetsInUnits?: true;
  /** Espera sugerida antes da próxima chamada (0 = pode seguir). */
  pauseSeconds(): number;
  /** Quem é o dono do acesso. */
  me(): Promise<{ id: string; name: string }>;
  adAccounts(): Promise<AdAccountInfo[]>;
  entities(accountId: string, level: AdLevel, after: string | null, limit?: number): Promise<Page<EntityInfo>>;
  dailyInsights(accountId: string, level: AdLevel, range: DateRange, after: string | null): Promise<Page<InsightRow>>;
  /** Pessoas únicas em períodos inteiros. Ausente quando a plataforma não informa. */
  reachByRange?(
    accountId: string,
    level: AdLevel,
    ranges: DateRange[],
    after: string | null,
  ): Promise<Page<InsightRow>>;
  reports?: {
    start(accountId: string, level: AdLevel, range: DateRange): Promise<string>;
    status(reportId: string): Promise<"running" | "done" | "failed">;
    rows(reportId: string, level: AdLevel, after: string | null): Promise<Page<InsightRow>>;
  };
  /** Termos buscados que mostraram os anúncios (só na pesquisa do Google). */
  searchTerms?(accountId: string, range: DateRange): Promise<SearchTermRow[]>;
}

/** Limite de uso da API: a leitura para e continua depois da espera. */
export class AdsRateLimitError extends IntegrationError {
  constructor(
    public readonly retryAfterSeconds: number,
    platform: AdPlatform = "meta",
  ) {
    super(
      `${capitalize(PLATFORM_INFO[platform].the)} pediu uma pausa nas consultas. A leitura continua sozinha em alguns minutos.`,
      true,
      { providerCode: "rate_limit" },
    );
  }
}

export const toNumber = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
export const toCount = (v: unknown): number => Math.max(0, Math.round(toNumber(v)));
export const toText = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
