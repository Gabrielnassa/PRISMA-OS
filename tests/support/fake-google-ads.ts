import { eachDay, windowEnding } from "../../src/lib/ads/dates";
import type { FakeReply, FakeRoute } from "./fake-fetch";
import { bodyOf } from "./fake-fetch";

/** Conta do Google Ads falsa: entende as consultas do cliente e devolve números fixos por dia. */
export interface FakeGoogleAccount {
  id: string;
  name?: string;
  /** Conta de administrador por onde o acesso passa. */
  manager?: string;
  campaigns: Array<{
    id: string;
    name: string;
    /** Em reais, por dia. */
    spend: number;
    /** Conversões por dia, por categoria do Google. */
    conversions?: Record<string, number>;
    bidding?: string;
    channel?: string;
    primaryStatus?: string;
    share?: { share: number; lostBudget: number; lostRank: number };
  }>;
  terms?: Array<{ campaign: string; term: string; spend: number; conversions: number; status?: string }>;
}

export const GOOGLE_LOGIN: FakeRoute[] = [
  {
    method: "POST",
    match: /oauth2\.googleapis\.com\/token/,
    reply: (_url, init) => ({
      json: {
        access_token: "ya29.acesso",
        expires_in: 3600,
        scope: "openid email https://www.googleapis.com/auth/adwords",
        ...(bodyOf(init).grant_type === "authorization_code" ? { refresh_token: "1//renovacao-do-google" } : {}),
      },
    }),
  },
  {
    match: /openidconnect\.googleapis\.com\/v1\/userinfo/,
    reply: () => ({ json: { sub: "108", email: "anuncios@agencia.test" } }),
  },
];

const micros = (v: number) => String(Math.round(v * 1_000_000));

export function googleAdsRoutes(
  account: FakeGoogleAccount,
  o: { intercept?: (query: string, init: RequestInit) => FakeReply | null } = {},
): FakeRoute[] {
  const root = account.manager ?? account.id;
  const entity = (level: string, c: FakeGoogleAccount["campaigns"][number]) => ({
    campaign: { id: c.id, name: c.name, biddingStrategyType: c.bidding ?? "MAXIMIZE_CONVERSIONS" },
    ...(level === "campaign" ? {} : { adGroup: { id: `${c.id}1`, name: `${c.name} grupo` } }),
    ...(level === "ad_group_ad" ? { adGroupAd: { ad: { id: `${c.id}2` } } } : {}),
  });
  const answer = (query: string): unknown[] => {
    const level = /FROM (\w+)/.exec(query)![1]!;
    if (level === "customer_client")
      return [
        ...(account.manager
          ? [
              {
                customerClient: {
                  id: account.manager,
                  descriptiveName: "Agência MCC",
                  manager: true,
                  currencyCode: "BRL",
                },
              },
            ]
          : []),
        {
          customerClient: {
            id: account.id,
            descriptiveName: account.name ?? "Conta Google",
            currencyCode: "BRL",
            timeZone: "America/Sao_Paulo",
            manager: false,
          },
        },
      ];
    const range = /BETWEEN '([\d-]+)' AND '([\d-]+)'/.exec(query);
    if (level === "search_term_view")
      return (account.terms ?? []).map((t) => ({
        campaign: { id: t.campaign },
        searchTermView: { searchTerm: t.term, status: t.status ?? "NONE" },
        metrics: { costMicros: micros(t.spend), impressions: "100", clicks: "10", conversions: t.conversions },
      }));
    if (!range)
      return account.campaigns.map((c) => {
        const e = entity(level, c);
        const state = { status: "ENABLED", primaryStatus: c.primaryStatus ?? "ELIGIBLE", primaryStatusReasons: [] };
        if (level === "campaign")
          return {
            campaign: {
              ...e.campaign,
              ...state,
              advertisingChannelType: c.channel ?? "SEARCH",
              endDateTime: "2037-12-30 23:59:59",
            },
            campaignBudget: { amountMicros: micros(80) },
          };
        if (level === "ad_group") return { ...e, adGroup: { ...e.adGroup, ...state } };
        return {
          ...e,
          adGroupAd: {
            ...state,
            ad: {
              id: `${c.id}2`,
              responsiveSearchAd: {
                headlines: [{ text: "Clínica no Centro" }, { text: "Agende hoje" }],
                descriptions: [{ text: "Atendimento de segunda a sábado." }],
              },
            },
          },
        };
      });
    const [, since, until] = range as unknown as [string, string, string];
    const span = 1 + Math.round((Date.parse(until) - Date.parse(since)) / 86_400_000);
    const days = eachDay(windowEnding(until, span));
    if (query.includes("conversion_action_category") && !query.includes("segments.date,"))
      return account.campaigns.flatMap((c) =>
        Object.entries(c.conversions ?? {}).map(([category, n]) => ({
          campaign: { id: c.id },
          segments: { conversionActionCategory: category },
          metrics: { conversions: n * days.length },
        })),
      );
    return account.campaigns.flatMap((c) =>
      days.flatMap((date): unknown[] =>
        query.includes("conversion_action_category")
          ? Object.entries(c.conversions ?? {}).map(([category, n]) => ({
              ...entity(level, c),
              segments: { date, conversionActionCategory: category },
              metrics: { conversions: n, conversionsValue: category === "PURCHASE" ? n * 200 : 0 },
            }))
          : [
              {
                ...entity(level, c),
                segments: { date },
                metrics: {
                  costMicros: micros(c.spend),
                  impressions: "1000",
                  clicks: "50",
                  ...(level === "campaign" && c.share
                    ? {
                        searchImpressionShare: c.share.share,
                        searchBudgetLostImpressionShare: c.share.lostBudget,
                        searchRankLostImpressionShare: c.share.lostRank,
                      }
                    : {}),
                },
              },
            ],
      ),
    );
  };
  return [
    ...GOOGLE_LOGIN,
    { match: /customers:listAccessibleCustomers/, reply: () => ({ json: { resourceNames: [`customers/${root}`] } }) },
    {
      method: "POST",
      match: /googleAds:search$/,
      reply: (_url, init) => {
        const { query } = bodyOf(init);
        return o.intercept?.(query!, init) ?? { json: { results: answer(query!) } };
      },
    },
  ];
}
