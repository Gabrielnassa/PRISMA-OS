import { eachDay, windowEnding } from "../../src/lib/ads/dates";
import type { FakeReply, FakeRoute } from "./fake-fetch";
import { bodyOf } from "./fake-fetch";

/** Conta de anúncios falsa: responde às rotas da API de Marketing com números fixos por dia. */
export interface FakeAdAccount {
  id: string;
  /** Um conjunto por campanha e um anúncio por conjunto. */
  campaigns: Array<{
    id: string;
    name: string;
    spend: number;
    leads: number;
    status?: string;
    learning?: boolean;
    /** Existe nos números, mas não na listagem (arquivada). */
    archived?: boolean;
  }>;
}

const levelId = { campaign: 0, adset: 1, ad: 2 } as const;
type Level = keyof typeof levelId;
const idOf = (campaign: string, level: Level) => `${campaign}${levelId[level] || ""}`;

function rows(account: FakeAdAccount, level: Level, since: string, until: string) {
  const days = eachDay(windowEnding(until, 1 + Math.round((Date.parse(until) - Date.parse(since)) / 86_400_000)));
  return account.campaigns.flatMap((c) =>
    days.map((d) => ({
      [`${level}_id`]: idOf(c.id, level),
      [`${level}_name`]: `${c.name} ${level}`,
      ...(level === "adset" ? { campaign_id: c.id } : level === "ad" ? { adset_id: idOf(c.id, "adset") } : {}),
      ...(level === "campaign" ? { objective: "OUTCOME_LEADS" } : {}),
      date_start: d,
      date_stop: d,
      spend: String(c.spend),
      impressions: "5000",
      reach: "4000",
      frequency: "1.25",
      clicks: "90",
      inline_link_clicks: "75",
      actions: [{ action_type: "lead", value: String(c.leads) }],
    })),
  );
}

export function metaAdsRoutes(
  account: FakeAdAccount,
  o: { pageSize?: number; intercept?: (url: URL, init: RequestInit) => FakeReply | null } = {},
): FakeRoute[] {
  const reports = new Map<string, { level: Level; since: string; until: string }>();
  const size = o.pageSize ?? 500;
  const paged = (all: unknown[], url: URL): FakeReply => {
    const start = Number(url.searchParams.get("after") ?? 0);
    const more = start + size < all.length;
    return {
      json: {
        data: all.slice(start, start + size),
        paging: more ? { cursors: { after: String(start + size) }, next: "https://graph.facebook.com/x" } : {},
      },
    };
  };
  const wrap =
    (fn: (url: URL, init: RequestInit) => FakeReply) =>
    (url: URL, init: RequestInit): FakeReply =>
      o.intercept?.(url, init) ?? fn(url, init);
  const listed = account.campaigns.filter((c) => !c.archived);
  const base = `/act_${account.id}/`;
  const list = (edge: string, map: (c: FakeAdAccount["campaigns"][number]) => unknown): FakeRoute => ({
    match: new RegExp(`${base}${edge}\\?`),
    reply: wrap((url) => paged(listed.map(map), url)),
  });
  return [
    list("campaigns", (c) => ({
      id: c.id,
      name: c.name,
      status: "ACTIVE",
      effective_status: c.status ?? "ACTIVE",
      objective: "OUTCOME_LEADS",
      daily_budget: "5000",
    })),
    list("adsets", (c) => ({
      id: idOf(c.id, "adset"),
      name: `${c.name} conjunto`,
      campaign_id: c.id,
      effective_status: c.status ?? "ACTIVE",
      optimization_goal: "LEAD_GENERATION",
      learning_stage_info: c.learning ? { status: "LEARNING", conversions: 12 } : { status: "SUCCESS" },
    })),
    list("ads", (c) => ({
      id: idOf(c.id, "ad"),
      name: `${c.name} anúncio`,
      adset_id: idOf(c.id, "adset"),
      effective_status: c.status ?? "ACTIVE",
      creative: { thumbnail_url: "https://scontent.example/a.jpg", title: "Agende já", body: "Vagas abertas" },
    })),
    {
      method: "POST",
      match: new RegExp(`${base}insights`),
      reply: wrap((_url, init) => {
        const b = bodyOf(init);
        const range = JSON.parse(b.time_range!) as { since: string; until: string };
        const id = String(9000 + reports.size);
        reports.set(id, { level: b.level as Level, ...range });
        return { json: { report_run_id: id } };
      }),
    },
    {
      match: /\/9\d{3}\/insights/,
      reply: wrap((url) => {
        const r = reports.get(/\/(9\d{3})\/insights/.exec(url.pathname)![1]!)!;
        return paged(rows(account, r.level, r.since, r.until), url);
      }),
    },
    {
      match: /\/9\d{3}\?/,
      reply: wrap(() => ({ json: { async_status: "Job Completed", async_percent_completion: 100 } })),
    },
    {
      match: new RegExp(`${base}insights`),
      reply: wrap((url) => {
        const level = url.searchParams.get("level") as Level;
        const ranges = url.searchParams.get("time_ranges");
        if (ranges) {
          const list = JSON.parse(ranges) as Array<{ since: string; until: string }>;
          return paged(
            account.campaigns.flatMap((c) =>
              list.map((r) => ({
                [`${level}_id`]: idOf(c.id, level),
                [`${level}_name`]: c.name,
                date_start: r.since,
                date_stop: r.until,
                // Cada período tem um alcance próprio: 1.000 pessoas por dia de período.
                reach: String(1000 * (1 + Math.round((Date.parse(r.until) - Date.parse(r.since)) / 86_400_000))),
              })),
            ),
            url,
          );
        }
        const range = JSON.parse(url.searchParams.get("time_range")!) as { since: string; until: string };
        return paged(rows(account, level, range.since, range.until), url);
      }),
    },
  ];
}

/** Login e contas visíveis para a conexão. */
export function metaAdsLoginRoutes(
  accounts: Array<{ id: string; name: string; currency?: string }>,
  o: { appId?: string; scopes?: string[]; userId?: string } = {},
): FakeRoute[] {
  return [
    {
      match: /oauth\/access_token/,
      reply: () => ({ json: { access_token: "EAAtokendeusuario0123456789012345678901234567", expires_in: 5_184_000 } }),
    },
    {
      match: /debug_token/,
      reply: () => ({
        json: {
          data: {
            app_id: o.appId ?? "1234567890",
            user_id: o.userId ?? "555",
            is_valid: true,
            scopes: o.scopes ?? ["ads_read", "business_management"],
            expires_at: 0,
          },
        },
      }),
    },
    { match: /\/me\?/, reply: () => ({ json: { id: o.userId ?? "555", name: "Agência Sistema" } }) },
    {
      match: /me\/adaccounts/,
      reply: () => ({
        json: {
          data: accounts.map((a) => ({
            account_id: a.id,
            name: a.name,
            currency: a.currency ?? "BRL",
            timezone_name: "America/Sao_Paulo",
            account_status: 1,
          })),
        },
      }),
    },
    { match: /me\/businesses/, reply: () => ({ json: { data: [] } }) },
  ];
}
