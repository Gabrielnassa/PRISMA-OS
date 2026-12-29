import { describe, expect, it } from "vitest";
import {
  aggregateMetric,
  computeMetric,
  formatChange,
  formatMetric,
  INPUT_LABELS,
  interpretMetric,
  isMetricId,
  METRIC_IDS,
  metricChange,
  METRICS,
  type InputKey,
  type MetricId,
  type MetricInputs,
} from "@/lib/metrics";

/** Mês de exemplo com contas fáceis de conferir à mão. */
const FULL: MetricInputs = {
  impressions: 200_000,
  clicks: 4_000,
  conversions: 100,
  adSpend: 5_000,
  adRevenue: 20_000,
  teamCost: 2_000,
  toolsCost: 500,
  agencyFee: 1_500,
  salesCost: 1_000,
  revenue: 50_000,
  grossMarginPct: 40,
  newCustomers: 10,
  activeCustomersStart: 100,
  cancelledCustomers: 5,
  mrr: 21_000,
  leads: 200,
  paidLeads: 125,
  mqls: 80,
  sqls: 40,
  wonLeads: 10,
  pageVisits: 2_500,
  pageLeads: 100,
  promoters: 60,
  passives: 25,
  detractors: 15,
};

const EXPECTED: Record<MetricId, number> = {
  cpa: 50, // 5000/100
  cpc: 1.25, // 5000/4000
  cpm: 25, // 5000/200000*1000
  cpl: 40, // 5000/125
  ctr: 0.02, // 4000/200000
  roas: 4, // 20000/5000
  roi: 1, // (50000*0,4 - 10000)/10000
  cac: 1_000, // 10000/10
  arpa: 200, // 21000/(100-5+10)
  ltv: 1_600, // 200*0,4/0,05
  ltv_cac: 1.6,
  mrr: 21_000,
  arr: 252_000,
  churn: 0.05,
  nps: 45, // 60% - 15%
  conv_pagina: 0.04,
  conv_mql: 0.4,
  conv_sql: 0.5,
  conv_cliente: 0.25,
  conv_total: 0.05,
};

/** Divisores de cada métrica: zerados, ela fica em branco com motivo. */
const DIVISORS: Partial<Record<MetricId, InputKey[]>> = {
  cpa: ["conversions"],
  cpc: ["clicks"],
  cpm: ["impressions"],
  cpl: ["paidLeads"],
  ctr: ["impressions"],
  roas: ["adSpend"],
  roi: ["adSpend", "teamCost", "toolsCost", "agencyFee", "salesCost"],
  cac: ["newCustomers"],
  churn: ["activeCustomersStart"],
  ltv: ["cancelledCustomers"],
  ltv_cac: ["cancelledCustomers"],
  nps: ["promoters", "passives", "detractors"],
  conv_pagina: ["pageVisits"],
  conv_mql: ["leads"],
  conv_sql: ["mqls"],
  conv_cliente: ["sqls"],
  conv_total: ["leads"],
};

describe("cálculo das métricas", () => {
  it.each(METRIC_IDS)("%s: valor conferido à mão", (id) => {
    const r = computeMetric(id, FULL);
    expect(r.reason).toBeNull();
    expect(r.value).toBeCloseTo(EXPECTED[id], 8);
  });

  it.each(METRIC_IDS)("%s: sem cada um dos dados, fica em branco e diz o que falta", (id) => {
    for (const key of METRICS[id].inputs) {
      // "Clientes no fim do mês" é calculado: o que falta é sempre um campo que a pessoa informa.
      const raw = key === "activeCustomersEnd" ? "newCustomers" : key;
      for (const absent of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
        const r = computeMetric(id, { ...FULL, [raw]: absent });
        expect(r.value).toBeNull();
        expect(r.missing).toContain(raw);
        expect(r.reason).toContain(INPUT_LABELS[raw]);
      }
    }
  });

  it.each(Object.entries(DIVISORS) as Array<[MetricId, InputKey[]]>)(
    "%s: divisor zero nunca vira Infinity nem zero",
    (id, keys) => {
      const r = computeMetric(id, { ...FULL, ...Object.fromEntries(keys.map((k) => [k, 0])) });
      expect(r.value).toBeNull();
      expect(r.reason).toBeTruthy();
      expect(r.missing).toEqual([]);
    },
  );

  it.each(METRIC_IDS)("%s: tudo zero ou tudo vazio nunca produz número inventado", (id) => {
    const zeros = Object.fromEntries(Object.keys(INPUT_LABELS).map((k) => [k, 0]));
    const z = computeMetric(id, zeros);
    if (id === "mrr" || id === "arr") expect(z.value).toBe(0);
    else expect(z.value).toBeNull();
    expect(computeMetric(id, {}).value).toBeNull();
  });

  it("zero no numerador é um resultado de verdade", () => {
    expect(computeMetric("ctr", { clicks: 0, impressions: 10 }).value).toBe(0);
    expect(computeMetric("churn", { cancelledCustomers: 0, activeCustomersStart: 10 }).value).toBe(0);
    expect(computeMetric("roas", { adRevenue: 0, adSpend: 10 }).value).toBe(0);
  });

  it("ROI desconta todos os custos e o custo do produto; pode ser negativo", () => {
    expect(computeMetric("roi", { ...FULL, revenue: 10_000 }).value).toBeCloseTo(-0.6, 8); // (4000-10000)/10000
    expect(computeMetric("roi", { ...FULL, revenue: 25_000 }).value).toBe(0);
    // ROAS bom e ROI negativo ao mesmo tempo: é por isso que os dois aparecem.
    const thin = { ...FULL, grossMarginPct: 10 };
    expect(computeMetric("roas", thin).value).toBe(4);
    expect(computeMetric("roi", thin).value).toBeLessThan(0);
  });

  it("CAC zero não vira LTV:CAC infinito", () => {
    const r = computeMetric("ltv_cac", { ...FULL, adSpend: 0, teamCost: 0, toolsCost: 0, agencyFee: 0, salesCost: 0 });
    expect(r).toMatchObject({ value: null, missing: [] });
  });

  it("mais leads que visitas na página é medição incompleta, não conversão acima de 100%", () => {
    expect(computeMetric("conv_pagina", { pageLeads: 5, pageVisits: 3 })).toMatchObject({ value: null, missing: [] });
  });

  it("NPS vai de -100 a 100", () => {
    expect(computeMetric("nps", { promoters: 0, passives: 0, detractors: 4 }).value).toBe(-100);
    expect(computeMetric("nps", { promoters: 4, passives: 0, detractors: 0 }).value).toBe(100);
    expect(computeMetric("nps", { promoters: 0, passives: 4, detractors: 0 }).value).toBe(0);
  });
});

describe("agregados: soma e depois divide", () => {
  it("não é a média das taxas", () => {
    const rows = [
      { clicks: 10, impressions: 100 }, // 10%
      { clicks: 10, impressions: 900 }, // 1,1%
    ];
    expect(aggregateMetric("ctr", rows, "months")).toMatchObject({ value: 0.02, used: 2, total: 2 });
  });

  it("só entram as linhas completas, e a cobertura aparece", () => {
    const rows = [
      { adSpend: 100, paidLeads: 10 },
      { adSpend: null, paidLeads: 90 },
      { adSpend: 300, paidLeads: 10 },
    ];
    expect(aggregateMetric("cpl", rows, "clients")).toMatchObject({ value: 20, used: 2, total: 3 });
  });

  it("mês sem cliente novo continua pesando no custo do CAC", () => {
    const costs = { teamCost: 0, toolsCost: 0, agencyFee: 0, salesCost: 0 };
    const rows = [
      { ...costs, adSpend: 1_000, newCustomers: 0 },
      { ...costs, adSpend: 1_000, newCustomers: 4 },
    ];
    expect(aggregateMetric("cac", rows, "months").value).toBe(500);
  });

  it("margem é ponderada pela receita", () => {
    const costs = { adSpend: 100, teamCost: 0, toolsCost: 0, agencyFee: 0, salesCost: 0 };
    const rows = [
      { ...costs, revenue: 1_000, grossMarginPct: 10 },
      { ...costs, revenue: 9_000, grossMarginPct: 50 },
    ];
    // lucro bruto 100 + 4500 = 4600; custos 200.
    expect(aggregateMetric("roi", rows, "months").value).toBeCloseTo(22, 8);
  });

  it("no período, MRR é o do último mês e o churn é ponderado", () => {
    const base = { newCustomers: 0, grossMarginPct: 50 };
    const rows = [
      { ...base, mrr: 1_000, activeCustomersStart: 100, cancelledCustomers: 0 },
      { ...base, mrr: 2_000, activeCustomersStart: 100, cancelledCustomers: 20 },
    ];
    expect(aggregateMetric("mrr", rows, "months").value).toBe(2_000);
    expect(aggregateMetric("churn", rows, "months").value).toBeCloseTo(0.1, 8);
    // Mês sem cancelamento sozinho não dá LTV; o período dá: (2000/80) × 0,5 ÷ 0,1.
    expect(computeMetric("ltv", rows[0]!).value).toBeNull();
    expect(aggregateMetric("ltv", rows, "months").value).toBeCloseTo(125, 8);
  });

  it("MRR, LTV, churn e NPS não se somam entre clientes", () => {
    for (const id of ["mrr", "arr", "ltv", "ltv_cac", "arpa", "churn", "nps"] as const)
      expect(aggregateMetric(id, [FULL, FULL], "clients")).toMatchObject({ value: null, used: 0, total: 2 });
    expect(aggregateMetric("roas", [FULL, FULL], "clients").value).toBe(4);
  });

  it("sem linhas ou sem linha completa, fica em branco", () => {
    expect(aggregateMetric("cac", [], "months")).toMatchObject({ value: null, used: 0, total: 0 });
    const r = aggregateMetric("cpl", [{ adSpend: null, paidLeads: 3 }], "months");
    expect(r).toMatchObject({ value: null, missing: ["adSpend"], used: 0, total: 1 });
  });

  it.each(METRIC_IDS)("%s: agregar um único mês dá o mesmo que o mês", (id) => {
    expect(aggregateMetric(id, [FULL], "months").value).toBeCloseTo(EXPECTED[id], 8);
  });
});

describe("leitura, mudança e formato", () => {
  it.each([
    [0.99, "bad", "Perde dinheiro a cada cliente"],
    [1, "warn", "Apertado"],
    [2.99, "warn", "Apertado"],
    [3, "good", "Saudável"],
    [12, "good", "Saudável"],
  ])("LTV:CAC de %s", (value, level, text) => {
    expect(interpretMetric("ltv_cac", value)).toEqual({ level, text });
  });
  it("ROI, ROAS e NPS têm leitura; sem valor ou sem regra, nenhuma", () => {
    expect(interpretMetric("roi", -0.1)?.level).toBe("bad");
    expect(interpretMetric("roi", 0)?.level).toBe("warn");
    expect(interpretMetric("roi", 0.1)?.level).toBe("good");
    expect(interpretMetric("roas", 0.9)?.level).toBe("bad");
    expect(interpretMetric("roas", 4)?.level).toBe("warn");
    expect(interpretMetric("nps", -1)?.level).toBe("bad");
    expect(interpretMetric("nps", 80)?.text).toBe("Excelente");
    expect(interpretMetric("ltv_cac", null)).toBeNull();
    expect(interpretMetric("cac", 100)).toBeNull();
  });
  it("mudança: proporção para dinheiro, pontos para percentual e NPS, com o sentido certo", () => {
    expect(metricChange("cac", 80, 100)).toEqual({ kind: "relative", delta: -0.2, direction: "better" });
    expect(metricChange("mrr", 80, 100)).toEqual({ kind: "relative", delta: -0.2, direction: "worse" });
    const churn = metricChange("churn", 0.05, 0.03)!;
    expect(churn).toMatchObject({ kind: "points", direction: "worse" });
    expect(formatChange("churn", churn)).toBe("+2 p.p.");
    expect(formatChange("nps", metricChange("nps", 40, 50))).toBe("-10 pts");
    expect(metricChange("mrr", 100, 100)).toMatchObject({ delta: 0, direction: "same" });
    expect(metricChange("mrr", 100, 0)).toBeNull();
    expect(metricChange("mrr", null, 100)).toBeNull();
    expect(formatChange("mrr", null)).toBe("");
  });
  it("formato em português", () => {
    const plain = (s: string) => s.replace(/\u00a0/g, " ");
    expect(plain(formatMetric("cac", 12.5))).toBe("R$ 12,50");
    expect(plain(formatMetric("mrr", 21_000))).toBe("R$ 21.000");
    expect(formatMetric("ctr", 0.0213)).toBe("2,1%");
    expect(formatMetric("roas", 4)).toBe("4,0x");
    expect(formatMetric("nps", 45.4)).toBe("45");
    expect(formatMetric("cac", null)).toBe("—");
  });
  it("toda definição está completa", () => {
    for (const id of METRIC_IDS) {
      const m = METRICS[id];
      expect(m.id).toBe(id);
      for (const t of [m.sigla, m.name, m.explanation, m.formula]) expect(t.length).toBeGreaterThan(2);
      expect(m.inputs.length).toBeGreaterThan(0);
    }
    expect(isMetricId("cac")).toBe(true);
    expect(isMetricId("toString")).toBe(false);
    expect(isMetricId(undefined)).toBe(false);
  });
});
