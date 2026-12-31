import { IntegrationError } from "../errors";
import { readJson, socialFetch } from "./social/http";

/** Google Search Console API (v3), só leitura. */

export const SEARCH_CONSOLE_SCOPE = "https://www.googleapis.com/auth/webmasters.readonly";
export const SEARCH_CONSOLE_SCOPES = ["openid", "email", SEARCH_CONSOLE_SCOPE];
export const SEARCH_CONSOLE_RECONNECT =
  "A conexão com o Search Console expirou ou foi removida. Conecte de novo em Integrações.";

const API = "https://www.googleapis.com/webmasters/v3";
/** Máximo de linhas por consulta na API. */
const MAX_ROWS = 25_000;

export type SearchDimension = "date" | "query" | "page";

export interface SearchQuery {
  since: string;
  until: string;
  dimensions: SearchDimension[];
  /** `generativeAi`: só as respostas por IA do Google (sem posição). */
  scope?: "overall" | "generativeAi";
  limit?: number;
}

export interface SearchRow {
  keys: string[];
  clicks: number;
  impressions: number;
  position: number | null;
}

type ErrorBody = {
  error?: {
    message?: string;
    status?: string;
    errors?: Array<{ reason?: string }>;
    details?: Array<{ reason?: string }>;
  };
};

export function searchConsoleError(status: number, body: ErrorBody): IntegrationError {
  const e = body.error ?? {};
  const reasons = [...(e.errors ?? []), ...(e.details ?? [])].map((x) => x.reason ?? "");
  const suffix = e.message ? ` Mensagem do Google: ${e.message.slice(0, 300)}` : "";
  if (status === 401) return new IntegrationError(SEARCH_CONSOLE_RECONNECT, false, { providerCode: "token_invalid" });
  if (reasons.some((r) => r === "accessNotConfigured" || r === "SERVICE_DISABLED"))
    return new IntegrationError(
      "A Search Console API não está ativada no projeto do Google Cloud. Ative em APIs e serviços, Biblioteca, e tente de novo em alguns minutos.",
      false,
      { providerCode: "api_disabled" },
    );
  if (status === 429 || reasons.some((r) => /quota|rateLimit/i.test(r)))
    return new IntegrationError("O Google pediu uma pausa nas consultas. A leitura tenta de novo sozinha.", true, {
      providerCode: "rate_limit",
    });
  if (status === 403 || status === 404)
    return new IntegrationError(
      `A conta Google conectada não tem mais acesso a este site no Search Console.${suffix}`,
      false,
      { providerCode: "permission" },
    );
  return new IntegrationError(`O Search Console recusou a consulta (HTTP ${status}).${suffix}`, status >= 500, {
    providerCode: status === 400 ? "bad_request" : "search_console_error",
  });
}

export class SearchConsoleClient {
  constructor(private readonly token: string) {}

  private async call<T>(path: string, body?: unknown): Promise<T> {
    const res = await socialFetch(`${API}${path}`, {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: `Bearer ${this.token}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      network: "o Search Console",
      timeoutMs: 60_000,
    });
    const r = await readJson<T & ErrorBody>(res);
    if (!res.ok) throw searchConsoleError(res.status, r);
    return r;
  }

  /** Sites confirmados. Os que a conta só pediu para ver não têm números. */
  async sites(): Promise<string[]> {
    const r = await this.call<{ siteEntry?: Array<{ siteUrl?: string; permissionLevel?: string }> }>("/sites");
    return (r.siteEntry ?? [])
      .filter((s) => s.siteUrl && s.permissionLevel !== "siteUnverifiedUser")
      .map((s) => s.siteUrl!)
      .sort();
  }

  async query(siteUrl: string, q: SearchQuery): Promise<SearchRow[]> {
    const r = await this.call<{
      rows?: Array<{ keys?: string[]; clicks?: number; impressions?: number; position?: number }>;
    }>(`/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`, {
      startDate: q.since,
      endDate: q.until,
      dimensions: q.dimensions,
      type: "web",
      rowLimit: Math.min(q.limit ?? 1000, MAX_ROWS),
      ...(q.scope ? { scope: q.scope } : {}),
    });
    return (r.rows ?? []).map((row) => ({
      keys: row.keys ?? [],
      clicks: Math.round(row.clicks ?? 0),
      impressions: Math.round(row.impressions ?? 0),
      position: q.scope === "generativeAi" || row.position === undefined ? null : row.position,
    }));
  }
}
