import { addDays } from "../../src/lib/ads/dates";
import { bodyOf, type FakeReply, type FakeRoute } from "./fake-fetch";

/** Search Console falso: números fixos por dia e as listas de buscas e páginas de cada período. */
export interface FakeSearchConsole {
  sites: Array<{ siteUrl: string; permissionLevel: string }>;
  /** Último dia com números. */
  until: string;
  /** Quantos dias de história existem. */
  days: number;
  perDay: { clicks: number; impressions: number; position: number };
  ai?: { clicks: number; impressions: number } | "unsupported";
  queries?: Array<{ q: string; now: Numbers; before?: Numbers; pages?: Array<{ url: string; impressions: number }> }>;
  pages?: Array<{ url: string; now: Numbers; before?: Numbers }>;
}
type Numbers = { clicks: number; impressions: number; position: number };

const row = (keys: string[], n: { clicks: number; impressions: number; position?: number }) => ({
  keys,
  ctr: n.impressions ? n.clicks / n.impressions : 0,
  position: 0,
  ...n,
});

export function searchConsoleRoutes(
  site: FakeSearchConsole,
  o: { scope?: string; intercept?: (url: URL, body: Record<string, unknown>) => FakeReply | null } = {},
): FakeRoute[] {
  return [
    {
      method: "POST",
      match: /oauth2\.googleapis\.com\/token/,
      reply: (_url, init) => ({
        json: {
          access_token: "ya29.busca",
          expires_in: 3600,
          scope: o.scope ?? "openid email https://www.googleapis.com/auth/webmasters.readonly",
          ...(bodyOf(init).grant_type === "authorization_code" ? { refresh_token: "1//renovacao-busca" } : {}),
        },
      }),
    },
    {
      match: /openidconnect\.googleapis\.com\/v1\/userinfo/,
      reply: () => ({ json: { sub: "209", email: "seo@agencia.test" } }),
    },
    { match: /webmasters\/v3\/sites$/, reply: () => ({ json: { siteEntry: site.sites } }) },
    {
      method: "POST",
      match: /searchAnalytics\/query$/,
      reply: (url, init) => {
        const body = bodyOf(init) as unknown as {
          startDate: string;
          endDate: string;
          dimensions: string[];
          scope?: string;
        };
        const special = o.intercept?.(url, body);
        if (special) return special;
        const dims = body.dimensions.join(",");
        if (dims === "date") {
          const ai = body.scope === "generativeAi";
          if (ai && site.ai === "unsupported")
            return { status: 400, json: { error: { code: 400, message: "Scope not supported." } } };
          if (ai && !site.ai) return { json: {} };
          const numbers = ai ? (site.ai as { clicks: number; impressions: number }) : site.perDay;
          const dates = Array.from({ length: site.days }, (_, i) => addDays(site.until, -i)).filter(
            (d) => d >= body.startDate && d <= body.endDate,
          );
          return { json: { rows: dates.map((d) => row([d], numbers)) } };
        }
        const period = body.endDate === site.until ? "now" : "before";
        const list = (items: Array<{ key: string; now: Numbers; before?: Numbers }>) => ({
          json: { rows: items.flatMap((i) => (i[period] ? [row([i.key], i[period]!)] : [])) },
        });
        if (dims === "query") return list((site.queries ?? []).map((q) => ({ key: q.q, ...q })));
        if (dims === "page") return list((site.pages ?? []).map((p) => ({ key: p.url, ...p })));
        return {
          json: {
            rows: (site.queries ?? []).flatMap((q) =>
              (q.pages ?? []).map((p) =>
                row([q.q, p.url], { clicks: 0, impressions: p.impressions, position: q.now.position }),
              ),
            ),
          },
        };
      },
    },
  ];
}
