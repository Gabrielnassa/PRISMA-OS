import { describe, expect, it } from "vitest";
import { addDays, dateInTimeZone, daysInMonth, eachDay, hourInTimeZone, windowEnding } from "@/lib/ads/dates";
import { DEFAULT_THRESHOLDS, resolveThresholds, type AdGoal } from "@/lib/ads/goals";
import { changePct, mergeByDay, sumDays, type DailyMetrics } from "@/lib/ads/metrics";
import { monthPacing } from "@/lib/ads/pacing";
import { budgetFromApi, countResults, resultTypeFor } from "@/lib/ads/results";
import { formatChange, formatMoney, formatRoas } from "@/lib/ads/format";
import { evaluate, type EvaluationInput, type SignalId } from "@/lib/ads/verdict";

const TODAY = "2026-12-20";
const YESTERDAY = "2026-12-19";

function day(date: string, o: Partial<DailyMetrics> = {}): DailyMetrics {
  return {
    date,
    spend: 0,
    impressions: 0,
    reach: 0,
    clicks: 0,
    linkClicks: 0,
    landingPageViews: 0,
    results: 0,
    conversionValue: 0,
    video3s: 0,
    thruplays: 0,
    ...o,
  };
}

/** `days` dias iguais que terminam em `until`. */
function flat(until: string, days: number, o: Partial<DailyMetrics>): DailyMetrics[] {
  return eachDay(windowEnding(until, days)).map((d) => day(d, o));
}

const GOAL: AdGoal = {
  resultType: "lead",
  currency: "BRL",
  targetCostPerResult: 20,
  targetRoas: null,
  monthlyBudget: null,
};

function input(o: Partial<EvaluationInput> = {}): EvaluationInput {
  const days = o.days ?? [];
  return {
    today: TODAY,
    currency: "BRL",
    resultType: "lead",
    accountDays: days,
    goal: GOAL,
    thresholds: DEFAULT_THRESHOLDS,
    learning: { active: false, results: null },
    issues: [],
    reach7d: { current: null, previous: null },
    pacing: null,
    ...o,
    days,
  };
}

const ids = (o: ReturnType<typeof evaluate>): SignalId[] => o.signals.map((s) => s.id);
const signal = (o: ReturnType<typeof evaluate>, id: SignalId) => o.signals.find((s) => s.id === id)!;

/** 7 dias com gasto e resultados totais dados; CTR de 2% e CPM de 10 para não disparar outras causas. */
function week(spend: number, results: number, extra: Partial<DailyMetrics> = {}): DailyMetrics[] {
  return flat(YESTERDAY, 7, {
    spend: spend / 7,
    results: results / 7,
    impressions: 1000,
    linkClicks: 20,
    ...extra,
  });
}

describe("veredito pela meta de custo", () => {
  it.each([
    [200, 10, "boa"], // exatamente na meta
    [100, 10, "boa"],
    [201, 10, "atencao"],
    [260, 10, "atencao"], // exatamente 30% acima
    [261, 10, "ruim"],
    [400, 10, "ruim"],
  ] as const)("gasto %d com %d leads é %s", (spend, results, verdict) => {
    expect(evaluate(input({ days: week(spend, results) })).verdict).toBe(verdict);
  });

  it("o sinal traz os números, a diferença e o período", () => {
    const r = evaluate(input({ days: week(300, 10) }));
    expect(r.basis).toBe("goal_cost");
    expect(r.date).toBe(YESTERDAY);
    expect(r.summary).toBe("CPL de R$ 30,00 em 7 dias, 50% acima da meta, R$ 20,00.");
    const s = signal(r, "cost_vs_goal");
    expect(s).toMatchObject({ tone: "bad", current: 30, reference: 20, unit: "money", changePct: 50 });
    expect(s.window).toEqual({ since: "2026-12-13", until: "2026-12-19", days: 7 });
    expect(s.detail).toBe("R$ 300,00 para 10 leads de 13/12 a 19/12: CPL de R$ 30,00. Meta: R$ 20,00.");
    expect(r.action).toBe("reduzir_verba");
    expect(r.recommendation).toContain("20%");
  });

  it("o limite de atenção muda por cliente", () => {
    const thresholds = resolveThresholds({ attentionPct: 60 });
    expect(evaluate(input({ days: week(300, 10), thresholds })).verdict).toBe("atencao");
  });

  it("o dia de hoje, incompleto, nunca entra", () => {
    const days = [...week(200, 10), day(TODAY, { spend: 5000, impressions: 90_000, results: 0 })];
    const r = evaluate(input({ days }));
    expect(r.verdict).toBe("boa");
    expect(r.numbers.current.spend).toBe(200);
  });

  it("soma e depois divide: não é a média dos custos diários", () => {
    const days = [
      day(addDays(YESTERDAY, -1), { spend: 100, results: 1, impressions: 100 }), // custo 100
      day(YESTERDAY, { spend: 100, results: 9, impressions: 100 }), // custo 11,11
    ];
    const r = evaluate(input({ days, goal: { ...GOAL, targetCostPerResult: 25 } }));
    expect(r.numbers.current.cpa).toBe(20); // e não 55,56
    expect(r.verdict).toBe("boa");
  });

  it("meta de outro resultado ou de outra moeda não se aplica", () => {
    const days = [...week(200, 10), ...flat("2026-12-12", 28, { spend: 10, results: 1, impressions: 1000 })];
    const other = evaluate(input({ days, goal: { ...GOAL, resultType: "purchase" } }));
    expect(other.basis).toBe("account_history");
    expect(evaluate(input({ days, currency: "USD" })).basis).toBe("account_history");
  });
});

describe("gasto sem resultado e poucos dados", () => {
  it("2x a meta sem resultado é ruim, mesmo no aprendizado", () => {
    const days = week(40, 0);
    const r = evaluate(input({ days }));
    expect(r.verdict).toBe("ruim");
    expect(signal(r, "zero_results")).toMatchObject({ current: 40, reference: 40, action: "pausar" });
    expect(evaluate(input({ days, learning: { active: true, results: 0 } })).verdict).toBe("ruim");
  });

  it("abaixo de 2x a meta sem resultado diz quanto falta", () => {
    const r = evaluate(input({ days: week(25, 0) }));
    expect(r.verdict).toBe("sem_dados");
    expect(signal(r, "low_spend").detail).toContain("Faltam R$ 15,00 de gasto ou 3 resultados");
    expect(r.action).toBe("aguardar");
  });

  it("poucos resultados precisam do gasto mínimo; com 3 já dá para avaliar", () => {
    const one = evaluate(input({ days: week(10, 1) }));
    expect(one.verdict).toBe("sem_dados");
    expect(one.summary).toBe("Ainda não dá para avaliar: faltam R$ 30,00 de gasto ou 2 resultados.");
    expect(evaluate(input({ days: week(15, 3) })).verdict).toBe("boa");
    expect(evaluate(input({ days: week(100, 1) })).verdict).toBe("ruim");
  });

  it("aprendizado diz quantos resultados faltam", () => {
    const r = evaluate(input({ days: week(300, 10), learning: { active: true, results: 12 } }));
    expect(r.verdict).toBe("sem_dados");
    expect(signal(r, "learning").detail).toContain("12 de 50 resultados");
    expect(signal(r, "learning").detail).toContain("faltam 38");
  });

  it("sem gasto e sem linhas não divide por zero", () => {
    const r = evaluate(input({ days: [] }));
    expect(r.verdict).toBe("sem_dados");
    expect(ids(r)).toEqual(["no_spend"]);
    expect(r.numbers.current).toMatchObject({ cpa: null, cpc: null, cpm: null, ctr: null, roas: null });
    expect(JSON.stringify(r)).not.toMatch(/NaN|Infinity/);
  });

  it("sem meta e sem histórico pede a meta", () => {
    const r = evaluate(input({ days: week(300, 10), goal: null }));
    expect(r.verdict).toBe("sem_dados");
    expect(r.basis).toBe("none");
    expect(signal(r, "no_reference").detail).toContain("faltam 3");
    expect(r.recommendation).toContain("Defina a meta");
  });
});

describe("sem meta: histórico da própria conta", () => {
  // 28 dias antes da janela: custo médio de 10.
  const history = flat("2026-12-12", 28, { spend: 50, results: 5, impressions: 5000, linkClicks: 100 });

  it("compara com a média dos 28 dias anteriores à janela", () => {
    const r = evaluate(input({ days: week(150, 10), accountDays: [...history, ...week(150, 10)], goal: null }));
    expect(r.basis).toBe("account_history");
    expect(r.numbers.referenceCost).toBe(10);
    expect(r.numbers.historyWindow).toEqual({ since: "2026-11-15", until: "2026-12-12", days: 28 });
    expect(r.verdict).toBe("ruim");
    expect(signal(r, "cost_vs_history").referenceWindow).toEqual(r.numbers.historyWindow);
  });

  it("dias fora dos 28 não entram na média", () => {
    const old = flat("2026-11-14", 10, { spend: 9999, results: 1 });
    const r = evaluate(input({ days: week(90, 10), accountDays: [...old, ...history], goal: null }));
    expect(r.numbers.referenceCost).toBe(10);
    expect(r.verdict).toBe("boa");
  });
});

describe("meta de ROAS é o inverso", () => {
  const goal: AdGoal = { ...GOAL, resultType: "purchase", targetCostPerResult: null, targetRoas: 4 };
  const buy = (value: number) =>
    input({ resultType: "purchase", goal, days: week(100, 5, { conversionValue: value / 7 }) });

  it.each([
    [400, "boa"],
    [800, "boa"],
    [399, "atencao"],
    [308, "atencao"], // 4 ÷ 3,08 = 1,2987
    [307, "ruim"], // 4 ÷ 3,07 = 1,3029
    [100, "ruim"],
  ] as const)("vendas de %d com 100 de gasto é %s", (value, verdict) => {
    expect(evaluate(buy(value)).verdict).toBe(verdict);
  });

  it("descreve o ROAS e a meta", () => {
    const r = evaluate(buy(200));
    expect(r.summary).toBe("ROAS de 2,00x em 7 dias, 50% abaixo da meta de 4,00x.");
    expect(signal(r, "roas_vs_goal")).toMatchObject({ current: 2, reference: 4, changePct: -50, tone: "bad" });
  });

  it("compras sem valor apontam o rastreamento, não o desempenho", () => {
    const r = evaluate(buy(0));
    expect(r.verdict).toBe("atencao");
    expect(ids(r)).toContain("value_missing");
    expect(r.action).toBe("verificar_rastreamento");
  });

  it("zero compras usa o custo da meta ou do histórico; sem nenhum, espera", () => {
    const days = week(100, 0);
    expect(evaluate(input({ resultType: "purchase", goal, days, accountDays: [] })).verdict).toBe("sem_dados");
    const both = { ...goal, targetCostPerResult: 50 };
    expect(evaluate(input({ resultType: "purchase", goal: both, days })).verdict).toBe("ruim");
  });
});

describe("piora e atribuição", () => {
  const costs = (values: number[]) =>
    values.map((c, i) =>
      day(addDays(YESTERDAY, i - values.length + 1), { spend: c * 5, results: 5, impressions: 500 }),
    );

  it("3 altas seguidas levam uma campanha boa para atenção", () => {
    const r = evaluate(input({ days: costs([10, 10, 10, 10, 12, 14, 16]) }));
    expect(r.verdict).toBe("atencao");
    expect(signal(r, "worsening").detail).toBe("CPL por dia de 16/12 a 19/12: R$ 10,00, R$ 12,00, R$ 14,00, R$ 16,00.");
    expect(signal(r, "worsening").changePct).toBeCloseTo(60);
  });

  it("2 altas, uma pausa no meio ou variação de centavos não contam", () => {
    expect(evaluate(input({ days: costs([10, 10, 10, 10, 10, 12, 14]) })).verdict).toBe("boa");
    expect(evaluate(input({ days: costs([10, 10, 10, 10, 12, 11, 16]) })).verdict).toBe("boa");
    expect(evaluate(input({ days: costs([10, 10, 10, 10, 10.1, 10.2, 10.3]) })).verdict).toBe("boa");
    const gap = costs([10, 10, 10, 10, 12, 14, 16]).filter((d) => d.date !== "2026-12-17");
    expect(evaluate(input({ days: gap })).verdict).toBe("boa");
  });

  it("dia com gasto e sem resultado conta como piora", () => {
    const days = costs([10, 10, 10, 10, 12, 14, 16]);
    days[6] = day(YESTERDAY, { spend: 20, results: 0, impressions: 500 });
    const r = evaluate(input({ days }));
    expect(signal(r, "worsening")).toMatchObject({ current: null, changePct: null });
    expect(signal(r, "worsening").detail).toContain("sem resultado");
  });

  it("se só o último dia estraga o quadro, o veredito é um degrau mais leve", () => {
    const days = [
      ...flat(addDays(YESTERDAY, -1), 6, { spend: 20, results: 1, impressions: 500 }), // custo 20 = meta
      day(YESTERDAY, { spend: 100, results: 0, impressions: 500 }),
    ];
    const r = evaluate(input({ days }));
    expect(r.numbers.current.cpa).toBeCloseTo(36.67, 1);
    expect(r.verdict).toBe("atencao"); // seria ruim
    expect(signal(r, "attribution_lag")).toMatchObject({ reference: 20 });
    const off = resolveThresholds({ attributionLagDays: 0 });
    expect(evaluate(input({ days, thresholds: off })).verdict).toBe("ruim");
  });
});

describe("causas", () => {
  const before = (o: Partial<DailyMetrics>) => flat("2026-12-12", 28, o);

  it("CTR em queda aponta o criativo", () => {
    const days = [
      ...before({ spend: 50, results: 2.5, impressions: 5000, linkClicks: 100 }), // CTR 2%
      ...week(350, 10, { impressions: 5000, linkClicks: 50 }), // CTR 1%
    ];
    const r = evaluate(input({ days }));
    expect(r.verdict).toBe("ruim");
    expect(signal(r, "low_ctr")).toMatchObject({ current: 1, reference: 2, changePct: -50, unit: "percent" });
    expect(r.action).toBe("trocar_criativo");
  });

  it("CTR abaixo do mínimo vale sem histórico, mas não em campanha de alcance", () => {
    const low = { impressions: 5000, linkClicks: 10 };
    const r = evaluate(input({ days: week(300, 10, low) }));
    expect(signal(r, "low_ctr").detail).toContain("abaixo do mínimo de 0,50%");
    const reach = evaluate(
      input({
        resultType: "impressions",
        goal: { ...GOAL, resultType: "impressions", targetCostPerResult: 5 },
        days: week(300, 35, low),
      }),
    );
    expect(ids(reach)).not.toContain("low_ctr");
  });

  it("com poucas impressões não fala de CTR nem de CPM", () => {
    const r = evaluate(input({ days: week(300, 10, { impressions: 100, linkClicks: 0 }) }));
    expect(ids(r)).not.toContain("low_ctr");
    expect(ids(r)).not.toContain("cpm_rise");
  });

  it("cliques que não viram resultado apontam a página", () => {
    const days = [
      ...before({ spend: 50, results: 5, impressions: 5000, linkClicks: 100 }), // 5%
      ...week(350, 7, { impressions: 5000, linkClicks: 100 }), // 1%
    ];
    const r = evaluate(input({ days }));
    expect(signal(r, "conversion_drop")).toMatchObject({ current: 1, reference: 5, action: "rever_pagina" });
    expect(r.action).toBe("rever_pagina");
    // Sem histórico e com zero resultado, o sinal sai sem comparação.
    const zero = evaluate(input({ days: week(350, 0, { impressions: 5000, linkClicks: 100 }) }));
    expect(signal(zero, "conversion_drop")).toMatchObject({ current: 0, reference: null });
  });

  it("frequência subindo com CTR caindo é cansaço do criativo", () => {
    const days = [
      ...flat("2026-12-12", 7, { spend: 40, results: 2, impressions: 2000, linkClicks: 40 }),
      ...week(350, 10, { impressions: 2000, linkClicks: 30 }),
    ];
    const r = evaluate(input({ days, reach7d: { current: 4000, previous: 7000 } })); // 3,5 contra 2,0
    expect(signal(r, "fatigue")).toMatchObject({ current: 3.5, reference: 2, changePct: 75 });
    expect(r.action).toBe("trocar_criativo");
    // Sem o alcance do período, ou com frequência ainda baixa, não há como afirmar.
    expect(ids(evaluate(input({ days })))).not.toContain("fatigue");
    expect(ids(evaluate(input({ days, reach7d: { current: 10_000, previous: 14_000 } })))).not.toContain("fatigue");
  });

  it("CPM em alta aponta leilão ou público", () => {
    const days = [
      ...before({ spend: 50, results: 2.5, impressions: 5000, linkClicks: 100 }), // CPM 10
      ...week(420, 12, { impressions: 3000, linkClicks: 60 }), // CPM 20
    ];
    const r = evaluate(input({ days }));
    expect(signal(r, "cpm_rise").current).toBeCloseTo(20);
    expect(signal(r, "cpm_rise").reference).toBeCloseTo(10);
    expect(r.action).toBe("rever_publico");
  });

  it("resultados que somem de repente apontam pixel, pagamento ou anúncio recusado", () => {
    const days = [
      ...flat("2026-12-17", 14, { spend: 60, results: 6, impressions: 3000, linkClicks: 60 }), // custo 10
      ...flat(YESTERDAY, 2, { spend: 60, results: 0, impressions: 3000, linkClicks: 60 }),
    ];
    const r = evaluate(input({ days }));
    expect(signal(r, "sudden_zero")).toMatchObject({ current: 0, reference: 12 });
    expect(r.verdict).toBe("atencao"); // na janela inteira o custo ainda está dentro da meta
    expect(r.action).toBe("verificar_rastreamento");
    // Dois dias zerados com gasto pequeno são acaso.
    const small = days.map((d) => (d.date > "2026-12-17" ? { ...d, spend: 10 } : d));
    expect(ids(evaluate(input({ days: small })))).not.toContain("sudden_zero");
  });

  it("problema informado pela Meta aparece mesmo sem gasto", () => {
    const r = evaluate(input({ days: [], issues: ["1 anúncio recusado"] }));
    expect(ids(r)).toEqual(["delivery_issue", "no_spend"]);
    expect(r.action).toBe("trocar_criativo");
  });
});

describe("verba do mês", () => {
  const spendUntil = (perDay: number) => flat(YESTERDAY, 19, { spend: perDay });

  it.each([
    [100, "ok"],
    [120, "over"],
    [80, "under"],
  ] as const)("%d por dia para uma verba de 3100 em 31 dias: %s", (perDay, status) => {
    const p = monthPacing({ today: TODAY, monthlyBudget: 3100, days: spendUntil(perDay), tolerancePct: 10 });
    expect(p).toMatchObject({ status, spent: perDay * 19, expected: 1900, daysElapsed: 19, daysTotal: 31 });
    expect(p.projected).toBeCloseTo(perDay * 31);
  });

  it("no dia 1 não há dia completo; hoje e o mês anterior ficam fora", () => {
    const first = monthPacing({ today: "2026-12-01", monthlyBudget: 310, days: [], tolerancePct: 10 });
    expect(first).toMatchObject({ status: "no_data", projected: null, dailyToTarget: 10 });
    const days = [
      day("2026-11-30", { spend: 999 }),
      day("2026-12-01", { spend: 10 }),
      day("2026-12-02", { spend: 999 }),
    ];
    expect(monthPacing({ today: "2026-12-02", monthlyBudget: 310, days, tolerancePct: 10 }).spent).toBe(10);
  });

  it("entra no diagnóstico como contexto, sem mudar o veredito", () => {
    const pacing = monthPacing({ today: TODAY, monthlyBudget: 1000, days: spendUntil(100), tolerancePct: 10 });
    const r = evaluate(input({ days: week(140, 10), pacing }));
    expect(r.verdict).toBe("boa");
    expect(signal(r, "pacing").title).toBe("Verba do mês acima do ritmo");
    expect(r.action).toBe("aguardar"); // há folga no custo, mas não na verba
    expect(evaluate(input({ days: week(140, 10) })).action).toBe("aumentar_verba");
  });
});

describe("cálculos de apoio", () => {
  it("datas no fuso da conta", () => {
    const now = new Date("2026-12-20T02:30:00Z");
    expect(dateInTimeZone(now, "America/Sao_Paulo")).toBe("2026-12-19");
    expect(dateInTimeZone(now, "Europe/Lisbon")).toBe("2026-12-20");
    expect(dateInTimeZone(now, "Fuso/Inexistente")).toBe("2026-12-19");
    expect(hourInTimeZone(now, "America/Sao_Paulo")).toBe(23);
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(daysInMonth("2028-02-10")).toBe(29);
  });

  it("somas, junção por dia e variação", () => {
    const rows = [day("2026-12-01", { spend: 0.1, reach: 5 }), day("2026-12-01", { spend: 0.2, reach: 5 })];
    expect(sumDays(rows).spend).toBe(0.3);
    expect(mergeByDay(rows)).toHaveLength(1);
    expect(mergeByDay(rows)[0]!.reach).toBe(0);
    expect(rows[0]!.spend).toBe(0.1); // não altera a entrada
    expect(changePct(10, 0)).toBeNull();
    expect(changePct(null, 10)).toBeNull();
  });

  it("resultado pela meta de otimização, pelo evento e pelo objetivo", () => {
    expect(resultTypeFor({ optimizationGoal: "LEAD_GENERATION", objective: "OUTCOME_SALES" })).toBe("lead");
    expect(resultTypeFor({ optimizationGoal: "OFFSITE_CONVERSIONS", customEvent: "LEAD" })).toBe("lead");
    expect(resultTypeFor({ optimizationGoal: "OFFSITE_CONVERSIONS", objective: "OUTCOME_SALES" })).toBe("purchase");
    expect(resultTypeFor({ objective: "OUTCOME_AWARENESS" })).toBe("impressions");
    expect(resultTypeFor({ objective: "NOVO_OBJETIVO" })).toBe("link_click");
  });

  it("ações que se sobrepõem não são somadas", () => {
    const m = { impressions: 2500, linkClicks: 30, thruplays: 4 };
    const actions = { lead: 7, "onsite_conversion.lead_grouped": 5, "offsite_conversion.fb_pixel_lead": 2 };
    expect(countResults("lead", { ...m, actions })).toBe(7);
    expect(countResults("purchase", { ...m, actions })).toBe(0);
    expect(countResults("link_click", { ...m, actions })).toBe(30);
    expect(countResults("impressions", { ...m, actions })).toBe(2.5);
  });

  it("orçamento em centavos e moedas sem centavos", () => {
    expect(budgetFromApi("5000", "BRL")).toBe(50);
    expect(budgetFromApi("5000", "JPY")).toBe(5000);
    expect(budgetFromApi("0", "BRL")).toBeNull();
  });

  it("regras inválidas voltam ao padrão uma a uma", () => {
    const t = resolveThresholds({ attentionPct: "50", windowDays: 999, minCtr: "abc" });
    expect(t.attentionPct).toBe(50);
    expect(t.windowDays).toBe(DEFAULT_THRESHOLDS.windowDays);
    expect(t.minCtr).toBe(DEFAULT_THRESHOLDS.minCtr);
    expect(resolveThresholds(null)).toEqual(DEFAULT_THRESHOLDS);
  });

  it("formatos na moeda da conta", () => {
    expect(formatMoney(1234.5, "BRL")).toBe("R$ 1.234,50");
    expect(formatMoney(1234.5, "USD")).toBe("US$ 1.234,50");
    expect(formatMoney(null, "BRL")).toBe("—");
    expect(formatRoas(2.345)).toBe("2,35x");
    expect(formatChange(-12.4)).toBe("-12%");
  });
});
