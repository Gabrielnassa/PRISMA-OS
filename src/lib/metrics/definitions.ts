import type { InputKey } from "./inputs";

/** Unidade do valor: `pct` é fração (0,25 = 25%); `ratio` é vezes (3 = 3x); `nps` vai de -100 a 100. */
export type MetricUnit = "brl" | "pct" | "ratio" | "nps";
export type MetricGroup = "anuncios" | "retorno" | "aquisicao" | "recorrencia" | "funil";

/** Leitura de um valor: regra prática, nunca promessa de resultado. */
export interface Reading {
  level: "bad" | "warn" | "good";
  text: string;
}

type Values = Record<InputKey, number>;

interface Definition {
  sigla: string;
  name: string;
  explanation: string;
  formula: string;
  unit: MetricUnit;
  better: "higher" | "lower";
  group: MetricGroup;
  inputs: readonly InputKey[];
  /** Faz sentido somar entre clientes diferentes (ex.: ROAS da carteira)? */
  acrossClients: boolean;
  /** Recebe só dados presentes. Devolve o valor ou o motivo de não dar para calcular. */
  calc: (v: Values) => number | string;
  read?: (value: number) => Reading;
}

const per = (n: number, d: number, reason: string): number | string => (d > 0 ? n / d : reason);

/** Tudo o que se gasta para vender: anúncios, equipe, ferramentas, agência e vendas. */
const COSTS = ["adSpend", "teamCost", "toolsCost", "agencyFee", "salesCost"] as const satisfies readonly InputKey[];
const totalCost = (v: Values) => COSTS.reduce((t, k) => t + v[k], 0);

const LTV_INPUTS = [
  "mrr",
  "activeCustomersEnd",
  "grossMarginPct",
  "activeCustomersStart",
  "cancelledCustomers",
] as const satisfies readonly InputKey[];

/** LTV = ARPA × margem bruta ÷ churn mensal. */
function ltv(v: Values): number | string {
  if (v.activeCustomersStart <= 0) return "Nenhum cliente ativo no início do mês.";
  if (v.activeCustomersEnd <= 0) return "Nenhum cliente ativo no fim do mês.";
  if (v.cancelledCustomers <= 0)
    return "Nenhum cancelamento: sem churn não dá para estimar por quanto tempo o cliente fica. Use um período maior.";
  const arpa = v.mrr / v.activeCustomersEnd;
  const churn = v.cancelledCustomers / v.activeCustomersStart;
  return (arpa * (v.grossMarginPct / 100)) / churn;
}

function cac(v: Values): number | string {
  return per(totalCost(v), v.newCustomers, "Nenhum cliente novo no mês.");
}

const DEFINITIONS = {
  cpa: {
    sigla: "CPA",
    name: "Custo por aquisição (ou por ação)",
    explanation: "Quanto custou, em anúncios, cada conversão: uma compra, um cadastro ou outra ação definida.",
    formula: "investimento em anúncios ÷ conversões",
    unit: "brl",
    better: "lower",
    group: "anuncios",
    inputs: ["adSpend", "conversions"],
    acrossClients: true,
    calc: (v) => per(v.adSpend, v.conversions, "Nenhuma conversão no período."),
  },
  cpc: {
    sigla: "CPC",
    name: "Custo por clique",
    explanation: "Quanto custou cada clique no anúncio.",
    formula: "investimento em anúncios ÷ cliques",
    unit: "brl",
    better: "lower",
    group: "anuncios",
    inputs: ["adSpend", "clicks"],
    acrossClients: true,
    calc: (v) => per(v.adSpend, v.clicks, "Nenhum clique no período."),
  },
  cpm: {
    sigla: "CPM",
    name: "Custo por mil impressões",
    explanation: "Quanto custou mostrar o anúncio mil vezes. Indica o preço da atenção naquele público.",
    formula: "investimento em anúncios ÷ impressões × 1.000",
    unit: "brl",
    better: "lower",
    group: "anuncios",
    inputs: ["adSpend", "impressions"],
    acrossClients: true,
    calc: (v) => per(v.adSpend * 1000, v.impressions, "Nenhuma impressão no período."),
  },
  cpl: {
    sigla: "CPL",
    name: "Custo por lead",
    explanation: "Quanto custou, em anúncios, cada contato interessado que veio de anúncio.",
    formula: "investimento em anúncios ÷ leads vindos de anúncio",
    unit: "brl",
    better: "lower",
    group: "aquisicao",
    inputs: ["adSpend", "paidLeads"],
    acrossClients: true,
    calc: (v) => per(v.adSpend, v.paidLeads, "Nenhum lead com origem em anúncio. Confira os links com UTM."),
  },
  ctr: {
    sigla: "CTR",
    name: "Taxa de cliques",
    explanation: "De cada cem vezes que o anúncio apareceu, quantas viraram clique. Mede o interesse no criativo.",
    formula: "cliques ÷ impressões",
    unit: "pct",
    better: "higher",
    group: "anuncios",
    inputs: ["clicks", "impressions"],
    acrossClients: true,
    calc: (v) => per(v.clicks, v.impressions, "Nenhuma impressão no período."),
  },
  roas: {
    sigla: "ROAS",
    name: "Retorno sobre o investimento em anúncios",
    explanation:
      "Quantos reais de receita cada real de anúncio trouxe. Não desconta os outros custos: para isso, veja o ROI.",
    formula: "receita vinda dos anúncios ÷ investimento em anúncios",
    unit: "ratio",
    better: "higher",
    group: "retorno",
    inputs: ["adRevenue", "adSpend"],
    acrossClients: true,
    calc: (v) => per(v.adRevenue, v.adSpend, "Nenhum investimento em anúncios no mês."),
    read: (x) =>
      x < 1
        ? { level: "bad", text: "A receita não paga nem o anúncio" }
        : { level: "warn", text: "Paga o anúncio; confira o ROI para saber se dá lucro" },
  },
  roi: {
    sigla: "ROI",
    name: "Retorno sobre o investimento",
    explanation:
      "Lucro líquido de cada real investido, com todos os custos na conta: anúncios, equipe, ferramentas, honorários da agência, vendas e o custo do produto (pela margem bruta).",
    formula:
      "(receita × margem bruta − custos totais) ÷ custos totais, com custos totais = anúncios + equipe + ferramentas + agência + vendas",
    unit: "pct",
    better: "higher",
    group: "retorno",
    inputs: ["revenue", "grossMarginPct", ...COSTS],
    acrossClients: true,
    calc: (v) => {
      const cost = totalCost(v);
      return per(v.revenue * (v.grossMarginPct / 100) - cost, cost, "Nenhum custo no mês.");
    },
    read: (x) =>
      x < 0
        ? { level: "bad", text: "Prejuízo: os custos passam do lucro bruto" }
        : x === 0
          ? { level: "warn", text: "Empate: cobre os custos e não sobra" }
          : { level: "good", text: "Lucro depois de todos os custos" },
  },
  cac: {
    sigla: "CAC",
    name: "Custo de aquisição de cliente",
    explanation: "Quanto custou, somando todo o marketing e as vendas, conquistar cada cliente novo.",
    formula: "(anúncios + equipe + ferramentas + agência + vendas) ÷ novos clientes",
    unit: "brl",
    better: "lower",
    group: "aquisicao",
    inputs: [...COSTS, "newCustomers"],
    acrossClients: true,
    calc: cac,
  },
  ltv: {
    sigla: "LTV",
    name: "Valor do cliente ao longo do tempo",
    explanation:
      "Quanto um cliente deixa de lucro bruto enquanto continua com a empresa. Precisa ficar bem acima do CAC.",
    formula:
      "ARPA × margem bruta ÷ churn mensal. Supõe receita recorrente e que o cancelamento e o valor médio do período se mantenham",
    unit: "brl",
    better: "higher",
    group: "recorrencia",
    inputs: LTV_INPUTS,
    acrossClients: false,
    calc: ltv,
  },
  ltv_cac: {
    sigla: "LTV:CAC",
    name: "Relação entre LTV e CAC",
    explanation: "Quantas vezes o valor do cliente paga o que custou conquistá-lo.",
    formula: "LTV ÷ CAC",
    unit: "ratio",
    better: "higher",
    group: "recorrencia",
    inputs: [...LTV_INPUTS, ...COSTS, "newCustomers"],
    acrossClients: false,
    calc: (v) => {
      const l = ltv(v);
      if (typeof l === "string") return l;
      const c = cac(v);
      if (typeof c === "string") return c;
      return per(l, c, "CAC zero no mês: nenhum custo informado.");
    },
    // Regra prática de mercado (3 para 1), não uma lei: varia com o prazo de retorno do CAC.
    read: (x) =>
      x < 1
        ? { level: "bad", text: "Perde dinheiro a cada cliente" }
        : x < 3
          ? { level: "warn", text: "Apertado" }
          : { level: "good", text: "Saudável" },
  },
  arpa: {
    sigla: "ARPA",
    name: "Receita média por cliente",
    explanation: "Quanto cada cliente ativo paga por mês, em média. Entra no cálculo do LTV.",
    formula: "MRR ÷ clientes ativos no fim do mês",
    unit: "brl",
    better: "higher",
    group: "recorrencia",
    inputs: ["mrr", "activeCustomersEnd"],
    acrossClients: false,
    calc: (v) => per(v.mrr, v.activeCustomersEnd, "Nenhum cliente ativo no fim do mês."),
  },
  mrr: {
    sigla: "MRR",
    name: "Receita recorrente mensal",
    explanation: "Soma das mensalidades e assinaturas ativas no fim do mês. Vendas avulsas ficam de fora.",
    formula: "soma das mensalidades ativas no fim do mês",
    unit: "brl",
    better: "higher",
    group: "recorrencia",
    inputs: ["mrr"],
    acrossClients: false,
    calc: (v) => v.mrr,
  },
  arr: {
    sigla: "ARR",
    name: "Receita recorrente anual",
    explanation: "O MRR projetado para doze meses, se nada mudar.",
    formula: "MRR × 12",
    unit: "brl",
    better: "higher",
    group: "recorrencia",
    inputs: ["mrr"],
    acrossClients: false,
    calc: (v) => v.mrr * 12,
  },
  churn: {
    sigla: "Churn",
    name: "Taxa de cancelamento de clientes",
    explanation: "De cada cem clientes ativos no início do mês, quantos cancelaram até o fim.",
    formula: "cancelamentos ÷ clientes ativos no início do mês",
    unit: "pct",
    better: "lower",
    group: "recorrencia",
    inputs: ["cancelledCustomers", "activeCustomersStart"],
    acrossClients: false,
    calc: (v) => per(v.cancelledCustomers, v.activeCustomersStart, "Nenhum cliente ativo no início do mês."),
  },
  nps: {
    sigla: "NPS",
    name: "Net Promoter Score (índice de recomendação)",
    explanation:
      "Mede se os clientes recomendariam a empresa, de -100 a 100. Notas 9 e 10 são promotores, 7 e 8 neutros, 0 a 6 detratores.",
    formula: "% de promotores − % de detratores",
    unit: "nps",
    better: "higher",
    group: "recorrencia",
    inputs: ["promoters", "passives", "detractors"],
    acrossClients: false,
    calc: (v) =>
      per((v.promoters - v.detractors) * 100, v.promoters + v.passives + v.detractors, "Nenhuma resposta no período."),
    // Faixas usuais de mercado; compare sempre com o próprio histórico.
    read: (x) =>
      x < 0
        ? { level: "bad", text: "Mais detratores que promotores" }
        : x < 50
          ? { level: "warn", text: "Razoável" }
          : x < 75
            ? { level: "good", text: "Muito bom" }
            : { level: "good", text: "Excelente" },
  },
  conv_pagina: {
    sigla: "Conversão da LP",
    name: "Taxa de conversão da página de destino",
    explanation: "De cada cem visitas na página de destino, quantas viraram lead. É o número que o CRO tenta melhorar.",
    formula: "leads das páginas de destino ÷ visitas nas páginas",
    unit: "pct",
    better: "higher",
    group: "funil",
    inputs: ["pageLeads", "pageVisits"],
    acrossClients: true,
    calc: (v) =>
      v.pageVisits > 0 && v.pageLeads > v.pageVisits
        ? "Há mais leads que visitas: o código de visita não está em toda a página."
        : per(v.pageLeads, v.pageVisits, "Nenhuma visita registrada nas páginas de destino."),
  },
  conv_mql: {
    sigla: "Lead → MQL",
    name: "Conversão de lead em MQL",
    explanation: "Dos leads que entraram no mês, quantos o marketing qualificou até hoje.",
    formula: "leads do mês que chegaram a MQL ÷ leads do mês",
    unit: "pct",
    better: "higher",
    group: "funil",
    inputs: ["mqls", "leads"],
    acrossClients: true,
    calc: (v) => per(v.mqls, v.leads, "Nenhum lead no mês."),
  },
  conv_sql: {
    sigla: "MQL → SQL",
    name: "Conversão de MQL em SQL",
    explanation: "Dos leads qualificados pelo marketing, quantos a equipe de vendas aceitou até hoje.",
    formula: "leads do mês que chegaram a SQL ÷ leads do mês que chegaram a MQL",
    unit: "pct",
    better: "higher",
    group: "funil",
    inputs: ["sqls", "mqls"],
    acrossClients: true,
    calc: (v) => per(v.sqls, v.mqls, "Nenhum lead do mês chegou a MQL."),
  },
  conv_cliente: {
    sigla: "SQL → Cliente",
    name: "Conversão de SQL em cliente",
    explanation: "Dos leads aceitos por vendas, quantos fecharam até hoje.",
    formula: "leads do mês que viraram clientes ÷ leads do mês que chegaram a SQL",
    unit: "pct",
    better: "higher",
    group: "funil",
    inputs: ["wonLeads", "sqls"],
    acrossClients: true,
    calc: (v) => per(v.wonLeads, v.sqls, "Nenhum lead do mês chegou a SQL."),
  },
  conv_total: {
    sigla: "Lead → Cliente",
    name: "Conversão de lead em cliente",
    explanation: "Dos leads que entraram no mês, quantos viraram clientes até hoje.",
    formula: "leads do mês que viraram clientes ÷ leads do mês",
    unit: "pct",
    better: "higher",
    group: "funil",
    inputs: ["wonLeads", "leads"],
    acrossClients: true,
    calc: (v) => per(v.wonLeads, v.leads, "Nenhum lead no mês."),
  },
} as const satisfies Record<string, Definition>;

export type MetricId = keyof typeof DEFINITIONS;
export type MetricDefinition = Definition & { id: MetricId };

export const METRIC_IDS = Object.keys(DEFINITIONS) as MetricId[];
export const METRICS = Object.fromEntries(
  METRIC_IDS.map((id) => [id, { id, ...(DEFINITIONS[id] as Definition) }]),
) as Record<MetricId, MetricDefinition>;

export const isMetricId = (v: string | undefined): v is MetricId => v !== undefined && Object.hasOwn(DEFINITIONS, v);

export const METRIC_GROUP_LABELS: Record<MetricGroup, string> = {
  retorno: "Retorno",
  aquisicao: "Aquisição",
  recorrencia: "Receita e clientes",
  funil: "Funil",
  anuncios: "Anúncios",
};
