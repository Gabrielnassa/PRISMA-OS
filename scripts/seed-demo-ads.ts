/**
 * Campanhas fictícias para a agência de demonstração (npm run seed:demo) e
 * para os testes de tela. Os números saem de fórmulas fixas sobre "há quantos
 * dias", então são sempre os mesmos em relação a hoje. As contas ficam
 * marcadas como demonstração: nunca são lidas das plataformas e a tela avisa.
 */
import { addDays, dateInTimeZone, daysBetween } from "../src/lib/ads/dates";
import type { AdPlatform } from "../src/lib/ads/platforms";
import type { ResultType } from "../src/lib/ads/results";
import { systemCtx, withTx, type Queryable } from "../src/server/db";
import { diagnoseAccount } from "../src/server/services/ads-diagnoses";
import { reachWindows } from "../src/server/services/ads-sync";

const ZONE = "America/Sao_Paulo";
const DAY = 86_400_000;

interface DemoAd {
  name: string;
  title: string;
  body: string;
  share: number;
  status?: string;
}

interface DemoCampaign {
  name: string;
  objective: string;
  result: ResultType;
  dailyBudget: number;
  /** Há quantos dias começou (até 90). */
  startedDaysAgo: number;
  /** Números de um dia, `ago` dias atrás (1 = ontem). */
  day: (ago: number) => { spend: number; cpm: number; ctr: number; results: number; value?: number };
  frequency: number;
  /** Frequência nos 7 dias anteriores, quando diferente (cansaço do criativo). */
  previousFrequency?: number;
  learning?: number;
  /** Pesquisa do Google: presença, perda por verba e por classificação (0 a 1). */
  search?: { share: number; lostBudget: number; lostRank: number };
  /** Termos buscados nos últimos 30 dias. */
  terms?: Array<{ term: string; spend: number; clicks: number; conversions: number; status?: string }>;
  adset: string;
  ads: DemoAd[];
}

export interface DemoAccount {
  /** Sem isto, Meta. */
  platform?: AdPlatform;
  name: string;
  externalId: string;
  goal: {
    result: ResultType;
    cost: number | null;
    roas: number | null;
    budget: number | null;
  } | null;
  campaigns: DemoCampaign[];
}

/** Oscilação suave e fixa, entre -1 e 1. */
const wave = (ago: number, phase: number) => Math.sin(ago * 1.7 + phase) * 0.6 + Math.sin(ago * 0.9 + phase * 2) * 0.4;

/** Resultados inteiros por dia com média exata: distribui as sobras pelos dias. */
const spread = (perDay: number, ago: number) => Math.floor((ago + 1) * perDay) - Math.floor(ago * perDay);

/** Por nome de cliente da demonstração, um caso de cada veredito. */
export const DEMO_ACCOUNTS: Record<string, DemoAccount> = {
  "Clínica Bem Viver": {
    name: "Clínica Bem Viver Ads",
    externalId: "demo-clinica",
    goal: { result: "lead", cost: 25, roas: null, budget: 8600 },
    campaigns: [
      {
        name: "Consultas, formulário",
        objective: "OUTCOME_LEADS",
        result: "lead",
        dailyBudget: 80,
        startedDaysAgo: 90,
        day: (ago) => ({
          spend: 78 + 6 * wave(ago, 1),
          cpm: 22 + 1.5 * wave(ago, 2),
          ctr: 1.7 + 0.15 * wave(ago, 3),
          results: spread(4, ago),
        }),
        frequency: 1.6,
        adset: "Moradores da região, 30 a 60 anos",
        ads: [
          { name: "Vídeo da equipe", title: "Agende sua consulta", body: "Atendimento com hora marcada.", share: 0.6 },
          { name: "Foto da recepção", title: "Cuide de você", body: "Consulta particular e convênios.", share: 0.4 },
        ],
      },
      {
        name: "Check-up anual",
        objective: "OUTCOME_LEADS",
        result: "lead",
        dailyBudget: 90,
        startedDaysAgo: 75,
        // Criativo cansado: CTR caiu pela metade e a frequência subiu.
        day: (ago) => ({
          spend: 88 + 5 * wave(ago, 4),
          cpm: 24 + 1.5 * wave(ago, 5),
          ctr: ago <= 7 ? 0.8 + 0.05 * wave(ago, 6) : 1.6 + 0.1 * wave(ago, 6),
          results: ago <= 7 ? spread(2, ago) : spread(3.6, ago),
        }),
        frequency: 3.9,
        previousFrequency: 2.4,
        adset: "Público amplo, 40 anos ou mais",
        ads: [
          {
            name: "Carrossel de exames",
            title: "Check-up completo",
            body: "Exames e retorno no mesmo lugar.",
            share: 1,
          },
        ],
      },
      {
        name: "Vacinação de adultos",
        objective: "OUTCOME_LEADS",
        result: "lead",
        dailyBudget: 40,
        startedDaysAgo: 3,
        day: (ago) => ({ spend: 14 + wave(ago, 7), cpm: 26, ctr: 1.1, results: ago === 1 ? 1 : 0 }),
        frequency: 1.1,
        learning: 1,
        adset: "Adultos da região",
        ads: [{ name: "Post da campanha", title: "Vacina em dia", body: "Confira o calendário adulto.", share: 1 }],
      },
    ],
  },
  "Ótica Clara": {
    name: "Ótica Clara Loja",
    externalId: "demo-otica",
    goal: { result: "purchase", cost: 60, roas: 3, budget: 6000 },
    campaigns: [
      {
        name: "Catálogo, remarketing",
        objective: "OUTCOME_SALES",
        result: "purchase",
        dailyBudget: 120,
        startedDaysAgo: 90,
        day: (ago) => {
          const results = spread(2.6, ago);
          return {
            spend: 118 + 8 * wave(ago, 1.5),
            cpm: 31 + 2 * wave(ago, 2.5),
            ctr: 1.5 + 0.1 * wave(ago, 3.5),
            results,
            value: results * 189.9,
          };
        },
        frequency: 1.9,
        adset: "Visitou a loja nos últimos 30 dias",
        ads: [
          { name: "Catálogo dinâmico", title: "A armação que você viu", body: "Troca grátis em 30 dias.", share: 0.7 },
          { name: "Coleção solar", title: "Óculos de sol", body: "Proteção UV em todas as lentes.", share: 0.3 },
        ],
      },
      {
        name: "Armações, público novo",
        objective: "OUTCOME_SALES",
        result: "purchase",
        dailyBudget: 70,
        startedDaysAgo: 60,
        // Vendia pouco e parou: gasto alto sem nenhuma compra nos últimos dias.
        day: (ago) => {
          const results = ago <= 9 ? 0 : spread(0.7, ago);
          return {
            spend: 68 + 5 * wave(ago, 2.2),
            cpm: 28 + 2 * wave(ago, 3.2),
            ctr: 1.2 + 0.1 * wave(ago, 4.2),
            results,
            value: results * 210,
          };
        },
        frequency: 1.4,
        adset: "Interesse em moda, 25 a 45 anos",
        ads: [
          { name: "Vídeo de provador", title: "Prove em casa", body: "Escolha três armações.", share: 1 },
          {
            name: "Preço em destaque",
            title: "A partir de R$ 149",
            body: "Armação com lente simples.",
            share: 0,
            status: "DISAPPROVED",
          },
        ],
      },
    ],
  },
  "Academia Movimento": {
    name: "Academia Movimento",
    externalId: "demo-academia",
    goal: null,
    campaigns: [
      {
        name: "Aula experimental, WhatsApp",
        objective: "OUTCOME_ENGAGEMENT",
        result: "conversation",
        dailyBudget: 50,
        startedDaysAgo: 90,
        // Custo cerca de 20% acima do histórico: leilão mais caro.
        day: (ago) => ({
          spend: 49 + 3 * wave(ago, 0.7),
          cpm: ago <= 7 ? 25 + wave(ago, 1.7) : 18.5 + wave(ago, 1.7),
          ctr: 1.6 + 0.1 * wave(ago, 2.7),
          results: ago <= 7 ? spread(4, ago) : spread(5, ago),
        }),
        frequency: 1.7,
        adset: "Até 5 km da academia",
        ads: [
          { name: "Convite da professora", title: "Primeira aula grátis", body: "Chame no WhatsApp.", share: 0.55 },
          { name: "Treino em grupo", title: "Treine acompanhado", body: "Turmas de manhã e à noite.", share: 0.45 },
        ],
      },
      {
        name: "Marca no bairro",
        objective: "OUTCOME_AWARENESS",
        result: "impressions",
        dailyBudget: 20,
        startedDaysAgo: 45,
        day: (ago) => ({ spend: 19.5 + wave(ago, 5), cpm: 9 + 0.4 * wave(ago, 6), ctr: 0.4, results: 0 }),
        frequency: 1.8,
        adset: "Moradores, 18 a 55 anos",
        ads: [{ name: "Fachada nova", title: "Estamos de casa nova", body: "Venha conhecer.", share: 1 }],
      },
    ],
  },
};

/** Contas de outras plataformas, somadas às da Meta de alguns clientes. */
export const DEMO_MORE: Array<{ client: string; account: DemoAccount }> = [
  {
    client: "Clínica Bem Viver",
    account: {
      platform: "google",
      name: "Clínica Bem Viver, Google",
      externalId: "demo-clinica-google",
      goal: null,
      campaigns: [
        {
          name: "Pesquisa, consultas na região",
          objective: "SEARCH",
          result: "lead",
          dailyBudget: 70,
          startedDaysAgo: 90,
          // Custo bom e verba curta: há buscas que a campanha não alcança.
          day: (ago) => ({
            spend: 68 + 3 * wave(ago, 1.2),
            cpm: 260 + 14 * wave(ago, 2.4),
            ctr: 7.4 + 0.5 * wave(ago, 3.1),
            results: spread(3.6, ago),
          }),
          frequency: 1,
          search: { share: 0.46, lostBudget: 0.34, lostRank: 0.2 },
          terms: [
            { term: "clínica médica perto de mim", spend: 612.4, clicks: 171, conversions: 34 },
            { term: "marcar consulta clínico geral", spend: 498.75, clicks: 139, conversions: 31 },
            { term: "clínica bem viver", spend: 121.3, clicks: 88, conversions: 25, status: "ADDED" },
            { term: "curso técnico de enfermagem", spend: 96.2, clicks: 31, conversions: 0 },
            { term: "consulta grátis pelo sus", spend: 84.9, clicks: 27, conversions: 0 },
            { term: "check-up preço", spend: 77.35, clicks: 22, conversions: 6 },
            { term: "vaga recepcionista clínica", spend: 41.1, clicks: 14, conversions: 0, status: "EXCLUDED" },
          ],
          adset: "Consultas",
          ads: [
            {
              name: "Anúncio de texto",
              title: "Consulta na sua região | Agende hoje | Convênios",
              body: "Clínico geral e especialidades, com hora marcada.",
              share: 1,
            },
          ],
        },
      ],
    },
  },
  {
    client: "Ótica Clara",
    account: {
      platform: "tiktok",
      name: "Ótica Clara, TikTok",
      externalId: "demo-otica-tiktok",
      goal: null,
      campaigns: [
        {
          name: "Provador em vídeo",
          objective: "WEB_CONVERSIONS",
          result: "purchase",
          dailyBudget: 40,
          startedDaysAgo: 40,
          day: (ago) => {
            const results = spread(0.9, ago);
            return {
              spend: 38 + 2 * wave(ago, 0.4),
              cpm: 14 + wave(ago, 1.4),
              ctr: 1.1 + 0.08 * wave(ago, 2.4),
              results,
              value: results * 120,
            };
          },
          frequency: 1.5,
          adset: "Moda e beleza, 18 a 34 anos",
          ads: [{ name: "Três armações em 15 s", title: "Ótica Clara", body: "Qual combina com você?", share: 1 }],
        },
      ],
    },
  },
];

type Day = {
  date: string;
  spend: number;
  impressions: number;
  linkClicks: number;
  clicks: number;
  results: number;
  value: number;
};

const cents = (v: number) => Math.round(v * 100) / 100;

function adDays(c: DemoCampaign, ad: DemoAd, today: string): Day[] {
  return Array.from({ length: c.startedDaysAgo }, (_, i) => c.startedDaysAgo - i).map((ago) => {
    const d = c.day(ago);
    const spend = cents(d.spend * ad.share);
    const impressions = Math.round((spend / d.cpm) * 1000);
    const linkClicks = Math.round((impressions * d.ctr) / 100);
    // O primeiro anúncio fica com o arredondamento: a soma fecha com a campanha.
    const results =
      c.result === "impressions"
        ? impressions / 1000
        : ad === c.ads[0]
          ? d.results - c.ads.slice(1).reduce((s, a) => s + Math.floor(d.results * a.share), 0)
          : Math.floor(d.results * ad.share);
    return {
      date: addDays(today, -ago),
      spend,
      impressions,
      linkClicks,
      clicks: Math.round(linkClicks * 1.35),
      results,
      value: d.results ? cents(((d.value ?? 0) * results) / d.results) : 0,
    };
  });
}

function sum(lists: Day[][]): Day[] {
  return lists[0]!.map((first, i) =>
    lists.slice(1).reduce(
      (a, list) => {
        const b = list[i]!;
        return {
          date: a.date,
          spend: cents(a.spend + b.spend),
          impressions: a.impressions + b.impressions,
          linkClicks: a.linkClicks + b.linkClicks,
          clicks: a.clicks + b.clicks,
          results: a.results + b.results,
          value: cents(a.value + b.value),
        };
      },
      { ...first },
    ),
  );
}

async function insertEntity(
  tx: Queryable,
  o: { org: string; client: string; account: string; level: string; parent: string | null; externalId: string },
  fields: Record<string, unknown>,
): Promise<string> {
  const all: Record<string, unknown> = {
    organization_id: o.org,
    client_id: o.client,
    ad_account_id: o.account,
    level: o.level,
    parent_id: o.parent,
    external_id: o.externalId,
    status: "ACTIVE",
    effective_status: "ACTIVE",
    ...fields,
  };
  const keys = Object.keys(all);
  const r = await tx.query<{ id: string }>(
    `INSERT INTO ad_entities (${keys.join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`,
    Object.values(all),
  );
  return r.rows[0]!.id;
}

async function insertDays(
  tx: Queryable,
  o: { org: string; client: string; entity: string; campaign: DemoCampaign; today: string; platform: AdPlatform },
  days: Day[],
  search?: DemoCampaign["search"],
) {
  // O Google não informa pessoas únicas.
  const hasReach = o.platform !== "google";
  const reach = new Map<string, Record<string, number>>();
  for (const w of hasReach ? reachWindows(o.today) : []) {
    const inside = days.filter((d) => d.date >= w.range.since && d.date <= w.range.until);
    if (inside.length === 0) continue;
    const isPrevious = daysBetween(w.date, o.today) > 1;
    const base = isPrevious ? (o.campaign.previousFrequency ?? o.campaign.frequency) : o.campaign.frequency;
    // Em períodos maiores a mesma pessoa vê mais vezes.
    const frequency = Math.max(1, base * (inside.length / 7) ** 0.35);
    const people = Math.round(inside.reduce((s, d) => s + d.impressions, 0) / frequency);
    if (people > 0) reach.set(w.date, { ...reach.get(w.date), [w.key]: people });
  }
  await tx.query(
    `INSERT INTO ad_metrics_daily (entity_id, date, organization_id, client_id, spend, impressions, reach, frequency, clicks, link_clicks, results, result_type,
       conversion_value, reach_windows, search_share, search_lost_budget, search_lost_rank)
     SELECT $1, r.date, $2, $3, r.spend, r.impressions, r.reach, CASE WHEN r.reach > 0 THEN r.impressions::numeric / r.reach ELSE 0 END, r.clicks, r.link_clicks,
            r.results, $4, r.value, r.reach_windows, $6, $7, $8
     FROM jsonb_to_recordset($5::jsonb) AS r(date date, spend numeric, impressions bigint, reach bigint, clicks bigint, link_clicks bigint, results numeric,
       value numeric, reach_windows jsonb)`,
    [
      o.entity,
      o.org,
      o.client,
      o.campaign.result,
      JSON.stringify(
        days.map((d) => ({
          date: d.date,
          spend: d.spend,
          impressions: d.impressions,
          reach: hasReach ? Math.round(d.impressions / 1.15) : 0,
          clicks: d.clicks,
          link_clicks: d.linkClicks,
          results: d.results,
          value: d.value,
          reach_windows: reach.get(d.date) ?? {},
        })),
      ),
      search?.share ?? null,
      search?.lostBudget ?? null,
      search?.lostRank ?? null,
    ],
  );
}

/** Grava uma conta de demonstração (campanhas, números, meta) e calcula os diagnósticos dos últimos dias. */
export async function seedDemoAccount(o: {
  organizationId: string;
  clientId: string;
  account: DemoAccount;
  now?: Date;
}): Promise<void> {
  const now = o.now ?? new Date();
  const today = dateInTimeZone(now, ZONE);
  const { organizationId: org, clientId: client, account } = o;
  const platform = account.platform ?? "meta";
  const accountId = await withTx(systemCtx("seed.ads"), async (tx) => {
    const syncedAt = new Date(now.getTime() - 2 * 3_600_000).toISOString();
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO ad_accounts (organization_id, client_id, platform, external_id, name, currency, timezone, is_demo, sync_status, backfilled_at, last_synced_at)
       VALUES ($1, $2, $3, $4, $5, 'BRL', $6, true, 'ok', $7, $7) RETURNING id`,
      [org, client, platform, account.externalId, account.name, ZONE, syncedAt],
    );
    const id = rows[0]!.id;
    if (account.goal)
      await tx.query(
        `INSERT INTO client_ad_goals (client_id, organization_id, result_type, currency, target_cost_per_result, target_roas, monthly_budget)
         VALUES ($1, $2, $3, 'BRL', $4, $5, $6)`,
        [client, org, account.goal.result, account.goal.cost, account.goal.roas, account.goal.budget],
      );
    for (const [i, c] of account.campaigns.entries()) {
      const at = { org, client, account: id };
      const starts = new Date(now.getTime() - c.startedDaysAgo * DAY).toISOString();
      const key = `${account.externalId}-${i + 1}`;
      const campaign = await insertEntity(
        tx,
        { ...at, level: "campaign", parent: null, externalId: key },
        {
          name: c.name,
          objective: c.objective,
          result_type: c.result,
          daily_budget: c.dailyBudget,
          starts_at: starts,
        },
      );
      const adset = await insertEntity(
        tx,
        { ...at, level: "adset", parent: campaign, externalId: `${key}-1` },
        {
          name: c.adset,
          result_type: c.result,
          learning_stage: platform !== "meta" ? null : c.learning === undefined ? "SUCCESS" : "LEARNING",
          learning_results: c.learning ?? null,
          starts_at: starts,
        },
      );
      const lists: Day[][] = [];
      for (const [j, ad] of c.ads.entries()) {
        const entity = await insertEntity(
          tx,
          { ...at, level: "ad", parent: adset, externalId: `${key}-1-${j + 1}` },
          {
            name: ad.name,
            result_type: c.result,
            effective_status: ad.status ?? "ACTIVE",
            creative_title: ad.title,
            creative_body: ad.body,
          },
        );
        if (ad.share === 0) continue;
        const days = adDays(c, ad, today);
        lists.push(days);
        await insertDays(tx, { org, client, entity, campaign: c, today, platform }, days);
      }
      const total = sum(lists);
      const shared = { org, client, campaign: c, today, platform };
      await insertDays(tx, { ...shared, entity: adset }, total);
      await insertDays(tx, { ...shared, entity: campaign }, total, c.search);
      if (c.terms)
        await tx.query(
          `INSERT INTO ad_search_terms (entity_id, term, organization_id, client_id, status, since, until, spend, impressions, clicks, conversions)
           SELECT $1, r.term, $2, $3, coalesce(r.status, 'NONE'), $4, $5, r.spend, r.clicks * 13, r.clicks, r.conversions
           FROM jsonb_to_recordset($6::jsonb) AS r(term text, status text, spend numeric, clicks bigint, conversions numeric)`,
          [campaign, org, client, addDays(today, -30), addDays(today, -1), JSON.stringify(c.terms)],
        );
    }
    return id;
  });
  // O histórico de vereditos dos dias anteriores, do mais antigo para hoje.
  for (let ago = 5; ago >= 0; ago--) await diagnoseAccount(accountId, new Date(now.getTime() - ago * DAY));
}
