import { describe, expect, it } from "vitest";
import { searchShare, type DailyMetrics } from "@/lib/ads/metrics";
import { countResults, resultTypeFor, TIKTOK_RESULT } from "@/lib/ads/results";
import { AdsRateLimitError } from "@/server/integrations/ads-reader";
import { googleAdsError, googleDelivery, googleResultType } from "@/server/integrations/google-ads";
import { tiktokAdsError, tiktokDelivery } from "@/server/integrations/tiktok-ads";

describe("Google Ads: o que a campanha busca", () => {
  it("lance por visualização ou por mil impressões diz por si", () => {
    expect(googleResultType("TARGET_CPV", { lead: 9 })).toBe("video_view");
    expect(googleResultType("TARGET_CPM", {})).toBe("impressions");
  });
  it("nas outras, a categoria de conversão mais frequente; valor puxa para compra", () => {
    expect(googleResultType("TARGET_CPA", { lead: 9, purchase: 2 })).toBe("lead");
    expect(googleResultType("TARGET_ROAS", { lead: 9, purchase: 2 })).toBe("purchase");
    expect(googleResultType("MANUAL_CPC", { registration: 1 })).toBe("registration");
  });
  it("sem conversão nenhuma: quem otimiza conversão fica com conversão zerada; o resto, clique", () => {
    expect(googleResultType("MAXIMIZE_CONVERSIONS", {})).toBe("conversion");
    expect(googleResultType("TARGET_SPEND", {})).toBe("link_click");
    expect(googleResultType(null, {})).toBe("link_click");
  });
});

describe("situação da entrega", () => {
  it("Google", () => {
    expect(googleDelivery("campaign", "ENABLED", "ELIGIBLE", [])).toBe("ACTIVE");
    expect(googleDelivery("campaign", "ENABLED", "LIMITED", ["BUDGET_CONSTRAINED"])).toBe("ACTIVE");
    expect(googleDelivery("campaign", "ENABLED", "ENDED", [])).toBe("ENDED");
    expect(googleDelivery("campaign", "ENABLED", "PENDING", [])).toBe("SCHEDULED");
    expect(googleDelivery("campaign", "PAUSED", "PAUSED", [])).toBe("PAUSED");
    expect(googleDelivery("adset", "ENABLED", "NOT_ELIGIBLE", ["CAMPAIGN_PAUSED"])).toBe("CAMPAIGN_PAUSED");
    expect(googleDelivery("ad", "ENABLED", "NOT_ELIGIBLE", ["AD_GROUP_PAUSED"])).toBe("ADSET_PAUSED");
    expect(googleDelivery("ad", "ENABLED", "NOT_ELIGIBLE", ["AD_GROUP_AD_DISAPPROVED"])).toBe("DISAPPROVED");
    expect(googleDelivery("ad", "ENABLED", "PENDING", ["AD_GROUP_AD_UNDER_REVIEW"])).toBe("PENDING_REVIEW");
  });
  it("TikTok", () => {
    expect(tiktokDelivery("campaign", "ENABLE", "CAMPAIGN_STATUS_ENABLE")).toBe("ACTIVE");
    expect(tiktokDelivery("campaign", "ENABLE", "CAMPAIGN_STATUS_BUDGET_EXCEED")).toBe("BUDGET_REACHED");
    expect(tiktokDelivery("campaign", "DISABLE", "CAMPAIGN_STATUS_DISABLE")).toBe("PAUSED");
    expect(tiktokDelivery("adset", "ENABLE", "ADGROUP_STATUS_CAMPAIGN_DISABLE")).toBe("CAMPAIGN_PAUSED");
    expect(tiktokDelivery("ad", "ENABLE", "AD_STATUS_ADGROUP_DISABLE")).toBe("ADSET_PAUSED");
    expect(tiktokDelivery("ad", "ENABLE", "AD_STATUS_AUDIT_DENY")).toBe("DISAPPROVED");
    expect(tiktokDelivery("adset", "ENABLE", "ADGROUP_STATUS_NOT_START")).toBe("SCHEDULED");
    expect(tiktokDelivery("adset", "ENABLE", "ADGROUP_STATUS_TIME_DONE")).toBe("ENDED");
    expect(tiktokDelivery("adset", "ENABLE", "ADGROUP_STATUS_BALANCE_EXCEED")).toBe("PENDING_BILLING_INFO");
    expect(tiktokDelivery("campaign", "ENABLE", null)).toBe("ACTIVE");
  });
});

describe("resultado do TikTok", () => {
  it("vem da otimização do grupo e usa o número que o TikTok já contou", () => {
    expect(resultTypeFor({ optimizationGoal: "CONVERT", customEvent: "ON_WEB_ORDER" })).toBe("purchase");
    expect(resultTypeFor({ optimizationGoal: "CONVERT", customEvent: "BUTTON" })).toBe("conversion");
    expect(resultTypeFor({ optimizationGoal: "CLICK" })).toBe("link_click");
    expect(resultTypeFor({ objective: "APP_PROMOTION" })).toBe("app_install");
    const m = { impressions: 100, linkClicks: 7, thruplays: 3, actions: { [TIKTOK_RESULT]: 5 } };
    expect(countResults("purchase", m)).toBe(5);
    expect(countResults("video_view", m)).toBe(5);
    expect(countResults("link_click", m)).toBe(7);
  });
});

describe("erros das plataformas", () => {
  it("Google: limite com o tempo pedido, API desligada, acesso caído", () => {
    const limit = googleAdsError(
      429,
      {
        error: {
          details: [
            {
              errors: [
                {
                  errorCode: { quotaError: "RESOURCE_EXHAUSTED" },
                  details: { quotaErrorDetails: { retryDelay: "900s" } },
                },
              ],
            },
          ],
        },
      },
      "ler",
    );
    expect(limit).toBeInstanceOf(AdsRateLimitError);
    expect((limit as AdsRateLimitError).retryAfterSeconds).toBe(900);
    expect(limit.message).toContain("O Google pediu uma pausa");
    expect(googleAdsError(403, { error: { details: [{ reason: "SERVICE_DISABLED" }] } }, "ler").message).toContain(
      "Google Ads API não está ativada",
    );
    expect(googleAdsError(401, {}, "ler").code).toBe("token_invalid");
  });
  it("TikTok: o código no corpo decide, mesmo com HTTP 200", () => {
    expect(tiktokAdsError(200, { code: 40100 }, "ler")).toBeInstanceOf(AdsRateLimitError);
    expect(tiktokAdsError(200, { code: 40105 }, "ler").code).toBe("token_invalid");
    expect(tiktokAdsError(200, { code: 40001 }, "ler").code).toBe("permission");
    expect(tiktokAdsError(200, { code: 50000 }, "ler").retryable).toBe(true);
  });
});

describe("presença nas buscas", () => {
  const day = (date: string, impressions: number, search: DailyMetrics["search"]): DailyMetrics => ({
    date,
    spend: 1,
    impressions,
    reach: 0,
    clicks: 0,
    linkClicks: 0,
    landingPageViews: 0,
    results: 0,
    conversionValue: 0,
    video3s: 0,
    thruplays: 0,
    search,
  });
  it("cada dia pesa pelas buscas possíveis, não por igual", () => {
    const window = { since: "2026-12-01", until: "2026-12-02", days: 2 };
    const s = searchShare(
      [
        day("2026-12-01", 100, { share: 0.1, lostBudget: 0.9, lostRank: 0 }),
        day("2026-12-02", 100, { share: 1, lostBudget: 0, lostRank: 0 }),
      ],
      window,
    )!;
    // 200 impressões em 1.100 buscas possíveis.
    expect(s.share).toBeCloseTo((200 / 1100) * 100);
    expect(s.lostBudget).toBeCloseTo((900 / 1100) * 100);
    expect(searchShare([day("2026-12-01", 100, null)], window)).toBeNull();
  });
});
