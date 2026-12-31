import { eachDay, windowEnding } from "../../src/lib/ads/dates";
import type { FakeReply, FakeRoute } from "./fake-fetch";

/** Conta do TikTok Ads falsa: um grupo por campanha e um anúncio por grupo. */
export interface FakeTikTokAccount {
  id: string;
  campaigns: Array<{ id: string; name: string; spend: number; results: number; goal?: string; event?: string }>;
}

const ok = (data: unknown): FakeReply => ({ json: { code: 0, message: "OK", data } });
const API = "business-api\\.tiktok\\.com/open_api/v1\\.3";
const SUFFIX = { campaign: "", adgroup: "1", ad: "2" } as const;
type Level = keyof typeof SUFFIX;

export function tiktokAdsRoutes(
  account: FakeTikTokAccount,
  o: { intercept?: (url: URL) => FakeReply | null } = {},
): FakeRoute[] {
  const ids = (level: Level, c: FakeTikTokAccount["campaigns"][number]): Record<string, string> => ({
    [`${level}_id`]: `${c.id}${SUFFIX[level]}`,
    [`${level}_name`]: `${c.name} ${level}`,
    ...(level === "adgroup" ? { campaign_id: c.id } : level === "ad" ? { adgroup_id: `${c.id}1` } : {}),
  });
  const list = (level: Level, extra: (c: FakeTikTokAccount["campaigns"][number]) => object): FakeRoute => ({
    match: new RegExp(`${API}/${level}/get/`),
    reply: (url) => {
      const page = Number(url.searchParams.get("page"));
      const c = account.campaigns[page - 1];
      // Uma campanha por página, para passar pela paginação.
      return (
        o.intercept?.(url) ??
        ok({
          list: c ? [{ ...ids(level, c), operation_status: "ENABLE", ...extra(c) }] : [],
          page_info: { page, total_page: account.campaigns.length },
        })
      );
    },
  });
  return [
    {
      method: "POST",
      match: new RegExp(`${API}/oauth2/access_token/`),
      reply: () => ok({ access_token: "acesso-tiktok-ads-123456", scope: [4, 15], advertiser_ids: [account.id] }),
    },
    { match: new RegExp(`${API}/user/info/`), reply: () => ok({ core_user_id: 77, display_name: "Agência TikTok" }) },
    {
      match: new RegExp(`${API}/oauth2/advertiser/get/`),
      reply: () => ok({ list: [{ advertiser_id: account.id, advertiser_name: "Conta TikTok" }] }),
    },
    {
      match: new RegExp(`${API}/advertiser/info/`),
      reply: () =>
        ok({
          list: [
            {
              advertiser_id: account.id,
              name: "Conta TikTok",
              currency: "BRL",
              display_timezone: "America/Sao_Paulo",
              status: "STATUS_ENABLE",
            },
          ],
        }),
    },
    list("campaign", () => ({
      secondary_status: "CAMPAIGN_STATUS_ENABLE",
      objective_type: "WEB_CONVERSIONS",
      budget: 120.5,
      budget_mode: "BUDGET_MODE_DAY",
    })),
    list("adgroup", (c) => ({
      secondary_status: "ADGROUP_STATUS_DELIVERY_OK",
      optimization_goal: c.goal ?? "CONVERT",
      optimization_event: c.event ?? "ON_WEB_ORDER",
      budget: 0,
      budget_mode: "BUDGET_MODE_INFINITE",
    })),
    list("ad", () => ({ secondary_status: "AD_STATUS_DELIVERY_OK", ad_text: "Veja a coleção nova" })),
    {
      match: new RegExp(`${API}/report/integrated/get/`),
      reply: (url) => {
        const caught = o.intercept?.(url);
        if (caught) return caught;
        const level = url.searchParams.get("data_level")!.replace("AUCTION_", "").toLowerCase() as Level;
        const since = url.searchParams.get("start_date")!;
        const until = url.searchParams.get("end_date")!;
        const span = 1 + Math.round((Date.parse(until) - Date.parse(since)) / 86_400_000);
        const daily = url.searchParams.get("dimensions")!.includes("stat_time_day");
        const row = (c: FakeTikTokAccount["campaigns"][number], date?: string) => ({
          dimensions: {
            [`${level}_id`]: ids(level, c)[`${level}_id`],
            ...(date ? { stat_time_day: `${date} 00:00:00` } : {}),
          },
          metrics: {
            ...ids(level, c),
            spend: String(c.spend),
            impressions: "4000",
            reach: date ? "3000" : String(1000 * span),
            frequency: "1.33",
            clicks: "60",
            engagements: "90",
            result: String(c.results),
            conversion: String(c.results),
            engaged_view: "500",
            total_landing_page_view: "40",
            total_complete_payment_rate: String(c.results * 150),
            total_purchase_value: "0",
            total_onsite_shopping_value: "0",
          },
        });
        return ok({
          list: account.campaigns.flatMap((c) =>
            daily ? eachDay(windowEnding(until, span)).map((d) => row(c, d)) : [row(c)],
          ),
          page_info: { page: 1, total_page: 1 },
        });
      },
    },
  ];
}
