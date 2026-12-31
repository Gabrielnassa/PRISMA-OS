import { addDays, windowEnding, windowLabel, type DateWindow } from "./dates";
import { formatChange, formatCount, formatDecimal, formatMoney, formatPercent, formatRoas } from "./format";
import type { AdGoal, Thresholds } from "./goals";
import { capitalize, PLATFORM_INFO, type AdPlatform, type PlatformInfo } from "./platforms";
import { changePct, searchShare, sumDays, type DailyMetrics, type MetricTotals } from "./metrics";
import type { Pacing } from "./pacing";
import { AFTER_CLICK, costLabel, NOT_CLICK_BASED, RESULT_LABELS, resultCount, type ResultType } from "./results";

/**
 * Motor de veredito: regras fixas sobre números já lidos, sem IA, sem banco e
 * sem relógio (o "hoje" da conta vem na entrada). A mesma entrada dá sempre a
 * mesma saída. Regras explicadas em docs/CAMPANHAS.md.
 */

export const VERDICTS = ["ruim", "atencao", "sem_dados", "boa"] as const;
export type Verdict = (typeof VERDICTS)[number];
export const VERDICT_LABELS: Record<Verdict, string> = {
  boa: "Boa",
  atencao: "Atenção",
  ruim: "Ruim",
  sem_dados: "Sem dados",
};

export const ACTION_TYPES = [
  "pausar",
  "reduzir_verba",
  "aumentar_verba",
  "trocar_criativo",
  "rever_publico",
  "rever_pagina",
  "aguardar",
  "verificar_rastreamento",
] as const;
export type ActionType = (typeof ACTION_TYPES)[number];
export const ACTION_LABELS: Record<ActionType, string> = {
  pausar: "Pausar",
  reduzir_verba: "Reduzir a verba",
  aumentar_verba: "Aumentar a verba",
  trocar_criativo: "Trocar o criativo",
  rever_publico: "Rever o público",
  rever_pagina: "Rever a página",
  aguardar: "Aguardar",
  verificar_rastreamento: "Verificar o rastreamento",
};

/** Mudança de verba de uma vez: acima disso o conjunto volta para o aprendizado. */
export const MAX_BUDGET_CHANGE_PCT = 20;
/** Resultados que a Meta pede para um conjunto sair do aprendizado. */
const LEARNING_RESULTS = 50;
/** Abaixo disso, CTR e CPM oscilam demais para comparar. */
const MIN_IMPRESSIONS = 1000;
/** Pesquisa do Google: perder isto por falta de verba já mostra espaço para crescer. */
const BUDGET_LOST_PCT = 10;
/** Pesquisa do Google: perder isto por classificação é bem mais que o normal do leilão. */
const RANK_LOST_PCT = 40;
/** Resultados esperados a partir dos quais dois dias zerados deixam de ser acaso. */
const EXPECTED_FOR_SUDDEN_ZERO = 3;
const SUDDEN_ZERO_DAYS = 2;

export type SignalId =
  | "cost_vs_goal"
  | "roas_vs_goal"
  | "cost_vs_history"
  | "zero_results"
  | "worsening"
  | "sudden_zero"
  | "value_missing"
  | "delivery_issue"
  | "conversion_drop"
  | "fatigue"
  | "low_ctr"
  | "cpm_rise"
  | "budget_limited"
  | "rank_lost"
  | "pacing"
  | "attribution_lag"
  | "learning"
  | "low_spend"
  | "no_spend"
  | "no_reference";

export interface Signal {
  id: SignalId;
  tone: "good" | "warn" | "bad" | "info";
  title: string;
  /** Frase com os números exatos e os períodos comparados. */
  detail: string;
  current: number | null;
  reference: number | null;
  unit: "money" | "percent" | "roas" | "count";
  changePct: number | null;
  window: DateWindow | null;
  referenceWindow: DateWindow | null;
  /** O que este sinal sugere fazer. */
  action: ActionType | null;
}

export type Basis = "goal_cost" | "goal_roas" | "account_history" | "none";

export interface EvaluationInput {
  platform?: AdPlatform;
  /** Data de hoje no fuso da conta. O dia de hoje está incompleto e nunca entra. */
  today: string;
  currency: string;
  resultType: ResultType;
  /** Dias da própria campanha (ou conjunto, ou anúncio). */
  days: DailyMetrics[];
  /** Dias da conta inteira, só de campanhas que buscam o mesmo resultado. */
  accountDays: DailyMetrics[];
  goal: AdGoal | null;
  thresholds: Thresholds;
  learning: { active: boolean; results: number | null };
  /** Problemas de entrega informados pela plataforma (ex.: "1 anúncio recusado"). */
  issues: string[];
  /** Pessoas únicas nos últimos 7 dias completos e nos 7 anteriores (vêm prontas da plataforma). */
  reach7d: { current: number | null; previous: number | null };
  pacing: Pacing | null;
}

export interface Evaluation {
  /** Último dia completo avaliado. */
  date: string;
  verdict: Verdict;
  basis: Basis;
  summary: string;
  signals: Signal[];
  action: ActionType;
  recommendation: string;
  numbers: {
    window: DateWindow;
    historyWindow: DateWindow;
    current: MetricTotals;
    history: MetricTotals;
    accountHistory: MetricTotals;
    /** Custo de comparação (meta ou histórico da conta). */
    referenceCost: number | null;
    referenceRoas: number | null;
    /** Quanto o custo está em relação à comparação (1,3 = 30% acima). Em ROAS, a conta é invertida. */
    ratio: number | null;
  };
}

const WORSE: Record<Verdict, number> = { sem_dados: 0, boa: 0, atencao: 1, ruim: 2 };

function verdictFromRatio(r: number, attentionPct: number): Verdict {
  // Folga mínima contra resíduo de ponto flutuante: exatamente na meta é "boa"; exatamente 30% acima é "atenção".
  const EPS = 1e-9;
  if (r <= 1 + EPS) return "boa";
  return r <= 1 + attentionPct / 100 + EPS ? "atencao" : "ruim";
}

export function evaluate(input: EvaluationInput): Evaluation {
  const { currency, resultType, thresholds: t } = input;
  const platform = PLATFORM_INFO[input.platform ?? "meta"];
  const money = (v: number | null) => formatMoney(v, currency);
  const cost = costLabel(resultType);
  const many = RESULT_LABELS[resultType].many;
  const until = addDays(input.today, -1);
  const window = windowEnding(until, t.windowDays);
  const historyWindow = windowEnding(addDays(window.since, -1), t.baselineDays);
  const current = sumDays(input.days, window);
  const history = sumDays(input.days, historyWindow);
  const accountHistory = sumDays(input.accountDays, historyWindow);
  const period = windowLabel(window);
  const historyPeriod = windowLabel(historyWindow);

  // --- Com o que comparar: meta do cliente ou histórico da conta -----------
  const goal =
    input.goal && input.goal.resultType === resultType && input.goal.currency === currency ? input.goal : null;
  const historyCost = accountHistory.results >= t.minResults && accountHistory.spend > 0 ? accountHistory.cpa : null;
  let basis: Basis = "none";
  if (goal?.targetRoas && resultType === "purchase") basis = "goal_roas";
  else if (goal?.targetCostPerResult) basis = "goal_cost";
  else if (historyCost !== null) basis = "account_history";
  const referenceRoas = basis === "goal_roas" ? goal!.targetRoas : null;
  const referenceCost = basis === "none" ? null : (goal?.targetCostPerResult ?? historyCost);
  const referenceName = goal?.targetCostPerResult ? "a meta" : "a média da conta";

  const signals: Signal[] = [];
  const add = (s: Partial<Signal> & Pick<Signal, "id" | "tone" | "title" | "detail">) =>
    signals.push({
      current: null,
      reference: null,
      unit: "count",
      changePct: null,
      window,
      referenceWindow: null,
      action: null,
      ...s,
    });

  // Problemas informados pela plataforma valem em qualquer situação.
  if (input.issues.length > 0) {
    add({
      id: "delivery_issue",
      tone: "bad",
      title: "Problema na entrega",
      detail: `${capitalize(platform.the)} informou: ${input.issues.join("; ")}.`,
      current: input.issues.length,
      window: null,
      action: "trocar_criativo",
    });
  }

  let verdict: Verdict = "sem_dados";
  let summary = "";
  let ratioValue: number | null = null;
  const ratioOf = (m: MetricTotals): number | null => {
    if (basis === "goal_roas") return m.roas ? referenceRoas! / m.roas : null;
    return m.cpa !== null && referenceCost ? m.cpa / referenceCost : null;
  };

  const zeroLimit = referenceCost === null ? null : referenceCost * t.zeroResultMultiple;
  const minSpend = referenceCost === null ? null : referenceCost * t.minSpendMultiple;

  if (current.spend <= 0) {
    summary = `Sem gasto de ${period}.`;
    add({
      id: "no_spend",
      tone: "info",
      title: "Sem gasto no período",
      detail: `Nenhum gasto de ${period}. O veredito volta quando a campanha gastar.`,
      current: 0,
      unit: "money",
    });
  } else if (basis === "none") {
    const missing = Math.max(0, t.minResults - accountHistory.results);
    summary = "Falta uma referência: sem meta e com pouco histórico.";
    add({
      id: "no_reference",
      tone: "info",
      title: "Sem meta e sem histórico",
      detail: `A conta teve ${resultCount(accountHistory.results, resultType)} de ${historyPeriod}; o mínimo para comparar é ${t.minResults} (faltam ${formatCount(missing)}). Com a meta do cliente, o veredito sai sem esperar o histórico.`,
      current: accountHistory.results,
      reference: t.minResults,
      window: historyWindow,
    });
  } else if (current.results === 0 && zeroLimit !== null && current.spend >= zeroLimit - 0.005) {
    verdict = "ruim";
    summary = `${money(current.spend)} gastos em ${t.windowDays} dias sem nenhum resultado.`;
    add({
      id: "zero_results",
      tone: "bad",
      title: "Gasto sem resultado",
      detail: `${money(current.spend)} de ${period} e nenhum resultado. O limite é ${money(zeroLimit)} (${formatDecimal(t.zeroResultMultiple, 1)} vezes ${referenceName}, ${money(referenceCost)}).`,
      current: current.spend,
      reference: zeroLimit,
      unit: "money",
      changePct: changePct(current.spend, zeroLimit),
      action: "pausar",
    });
  } else if (input.learning.active) {
    // Só a Meta publica quantos resultados faltam para sair do aprendizado.
    const counted = (input.platform ?? "meta") === "meta";
    const have = input.learning.results ?? current.results;
    const missing = Math.max(0, LEARNING_RESULTS - have);
    summary = "Em fase de aprendizado: cedo para julgar.";
    add({
      id: "learning",
      tone: "info",
      title: "Fase de aprendizado",
      detail: counted
        ? `${formatCount(have)} de ${LEARNING_RESULTS} resultados desde a última mudança importante${missing ? ` (faltam ${formatCount(missing)})` : ""}. Mudar a campanha agora reinicia a contagem.`
        : `${capitalize(platform.the)} ainda ajusta os lances depois de uma mudança. Com ${resultCount(have, resultType)} de ${period}, os custos oscilam mais que o normal.`,
      current: have,
      reference: counted ? LEARNING_RESULTS : null,
      window: null,
      action: "aguardar",
    });
  } else if (
    current.results === 0 ||
    (current.results < t.minResults && (minSpend === null || current.spend < minSpend - 0.005))
  ) {
    // Sem resultado, só o limite de gasto decide; com algum, bastam os resultados mínimos ou o gasto mínimo.
    const limit = current.results === 0 ? zeroLimit : minSpend;
    const missingSpend = limit === null ? null : Math.max(0, limit - current.spend);
    const missingResults = Math.max(0, t.minResults - current.results);
    const need =
      missingSpend === null
        ? `${formatCount(missingResults)} ${missingResults === 1 ? "resultado" : "resultados"}`
        : `${money(missingSpend)} de gasto ou ${formatCount(missingResults)} ${missingResults === 1 ? "resultado" : "resultados"}`;
    summary = `Ainda não dá para avaliar: faltam ${need}.`;
    add({
      id: "low_spend",
      tone: "info",
      title: "Poucos dados",
      detail: `${money(current.spend)} e ${resultCount(current.results, resultType)} de ${period}. Faltam ${need}.`,
      current: current.spend,
      reference: limit,
      unit: "money",
      action: "aguardar",
    });
  } else {
    // --- Veredito pela meta ou pelo histórico ------------------------------
    ratioValue = ratioOf(current);
    if (ratioValue === null) {
      // Só acontece em ROAS: houve compra, mas nenhum valor chegou.
      verdict = "atencao";
      summary = `${resultCount(current.results, resultType)} sem valor informado: o ROAS não pode ser calculado.`;
      add({
        id: "value_missing",
        tone: "bad",
        title: "Compras sem valor",
        detail: `${resultCount(current.results, resultType)} de ${period} com valor total de ${money(0)}. ${capitalize(platform.tracking)} precisa enviar o valor da compra.`,
        current: 0,
        reference: referenceRoas,
        unit: "roas",
        action: "verificar_rastreamento",
      });
    } else {
      verdict = verdictFromRatio(ratioValue, t.attentionPct);
      const tone = verdict === "boa" ? "good" : verdict === "atencao" ? "warn" : "bad";
      if (basis === "goal_roas") {
        const change = changePct(current.roas, referenceRoas)!;
        const gap = Math.round(Math.abs(change));
        const position = gap === 0 ? "na meta" : `${formatPercent(gap)} ${change > 0 ? "acima" : "abaixo"} da meta`;
        summary = `ROAS de ${formatRoas(current.roas)} em ${t.windowDays} dias, ${position} de ${formatRoas(referenceRoas)}.`;
        add({
          id: "roas_vs_goal",
          tone,
          title: "ROAS e meta",
          detail: `${money(current.conversionValue)} em vendas para ${money(current.spend)} de gasto de ${period}: ROAS de ${formatRoas(current.roas)}. Meta: ${formatRoas(referenceRoas)}.`,
          current: current.roas,
          reference: referenceRoas,
          unit: "roas",
          changePct: change,
        });
      } else {
        const change = changePct(current.cpa, referenceCost)!;
        const gap = Math.round(Math.abs(change));
        const target = basis === "goal_cost" ? "da meta" : "da média da conta";
        const position =
          gap === 0
            ? basis === "goal_cost"
              ? "na meta"
              : "na média da conta"
            : `${formatPercent(gap)} ${change > 0 ? "acima" : "abaixo"} ${target}`;
        summary = `${cost} de ${money(current.cpa)} em ${t.windowDays} dias, ${position}, ${money(referenceCost)}.`;
        add({
          id: basis === "goal_cost" ? "cost_vs_goal" : "cost_vs_history",
          tone,
          title: basis === "goal_cost" ? `${cost} e meta` : `${cost} e histórico da conta`,
          detail: `${money(current.spend)} para ${resultCount(current.results, resultType)} de ${period}: ${cost} de ${money(current.cpa)}. ${
            basis === "goal_cost"
              ? `Meta: ${money(referenceCost)}.`
              : `Média da conta em ${many}, de ${historyPeriod}: ${money(referenceCost)}.`
          }`,
          current: current.cpa,
          reference: referenceCost,
          unit: "money",
          changePct: change,
          referenceWindow: basis === "goal_cost" ? null : historyWindow,
        });
      }

      // Conversões recentes ainda chegam: se só os últimos dias pioram o quadro, o veredito é um degrau mais leve.
      if (WORSE[verdict] > 0 && t.attributionLagDays > 0 && t.windowDays > t.attributionLagDays) {
        const settled = windowEnding(addDays(until, -t.attributionLagDays), t.windowDays - t.attributionLagDays);
        const m = sumDays(input.days, settled);
        const r = ratioOf(m);
        if (r !== null && m.results >= t.minResults && WORSE[verdictFromRatio(r, t.attentionPct)] < WORSE[verdict]) {
          verdict = verdict === "ruim" ? "atencao" : "boa";
          const roas = basis === "goal_roas";
          const value = (x: MetricTotals) => (roas ? formatRoas(x.roas) : money(x.cpa));
          add({
            id: "attribution_lag",
            tone: "info",
            title: "Conversões ainda em apuração",
            detail: `Sem ${t.attributionLagDays === 1 ? "o último dia" : `os últimos ${t.attributionLagDays} dias`}, o ${roas ? "ROAS" : cost} é ${value(m)} (${windowLabel(settled)}); com ${t.attributionLagDays === 1 ? "ele" : "eles"}, ${value(current)}. ${capitalize(platform.the)} ainda pode atribuir conversões recentes.`,
            current: roas ? current.roas : current.cpa,
            reference: roas ? m.roas : m.cpa,
            unit: roas ? "roas" : "money",
            changePct: roas ? changePct(current.roas, m.roas) : changePct(current.cpa, m.cpa),
            referenceWindow: settled,
          });
        }
      }
    }

    const worse = worseningStreak(input, until);
    if (worse) {
      if (verdict === "boa") verdict = "atencao";
      add({ ...worse, tone: "warn" });
    }
  }

  // --- Causas ---------------------------------------------------------------
  const judged = verdict !== "sem_dados";
  if (judged) {
    const sudden = suddenZero(input, until, historyCost ?? referenceCost);
    if (sudden) {
      if (verdict === "boa") verdict = "atencao";
      add(sudden);
    }
    const own = history.impressions >= MIN_IMPRESSIONS;
    const past = own ? history : accountHistory;
    const pastName = own ? "da campanha" : "da conta";
    if (current.impressions >= MIN_IMPRESSIONS) {
      const pastOk = past.impressions >= MIN_IMPRESSIONS;
      const ctrChange = pastOk ? changePct(current.ctr, past.ctr) : null;
      const dropped = ctrChange !== null && ctrChange <= -t.ctrDropPct;
      const underFloor = current.ctr !== null && current.ctr < t.minCtr;
      if (!NOT_CLICK_BASED.includes(resultType) && (dropped || underFloor)) {
        add({
          id: "low_ctr",
          tone: "warn",
          title: "CTR baixo",
          detail: dropped
            ? `${formatCount(current.linkClicks)} cliques em ${formatCount(current.impressions)} impressões de ${period}: CTR de ${formatPercent(current.ctr, 2)}. De ${historyPeriod}, a média ${pastName} foi ${formatPercent(past.ctr, 2)} (${formatChange(ctrChange)}). O anúncio ou a oferta chama pouca atenção.`
            : `${formatCount(current.linkClicks)} cliques em ${formatCount(current.impressions)} impressões de ${period}: CTR de ${formatPercent(current.ctr, 2)}, abaixo do mínimo de ${formatPercent(t.minCtr, 2)}. O anúncio ou a oferta chama pouca atenção.`,
          current: current.ctr,
          reference: dropped ? past.ctr : t.minCtr,
          unit: "percent",
          changePct: dropped ? ctrChange : changePct(current.ctr, t.minCtr),
          referenceWindow: dropped ? historyWindow : null,
          action: "trocar_criativo",
        });
      }
      const cpmChange = pastOk ? changePct(current.cpm, past.cpm) : null;
      if (cpmChange !== null && cpmChange >= t.cpmRisePct) {
        add({
          id: "cpm_rise",
          tone: "warn",
          title: "CPM em alta",
          detail: `CPM de ${money(current.cpm)} de ${period}; de ${historyPeriod}, a média ${pastName} foi ${money(past.cpm)} (${formatChange(cpmChange)}). Mais disputa no leilão ou público estreito.`,
          current: current.cpm,
          reference: past.cpm,
          unit: "money",
          changePct: cpmChange,
          referenceWindow: historyWindow,
          action: "rever_publico",
        });
      }
    }
    if (AFTER_CLICK.includes(resultType) && current.linkClicks >= t.minClicks) {
      const rates = history.linkClicks >= t.minClicks ? history : accountHistory;
      const change = rates.linkClicks >= t.minClicks ? changePct(current.conversionRate, rates.conversionRate) : null;
      if ((change !== null && change <= -t.conversionDropPct) || (change === null && current.results === 0)) {
        add({
          id: "conversion_drop",
          tone: "warn",
          title: "Cliques sem resultado",
          detail: `${resultCount(current.results, resultType)} em ${formatCount(current.linkClicks)} cliques de ${period}: ${formatPercent(current.conversionRate, 2)} de conversão.${
            change === null
              ? ""
              : ` De ${historyPeriod}, foi ${formatPercent(rates.conversionRate, 2)} (${formatChange(change)}).`
          } O clique chega, mas para na página, no formulário ou no atendimento.`,
          current: current.conversionRate,
          reference: change === null ? null : rates.conversionRate,
          unit: "percent",
          changePct: change,
          referenceWindow: change === null ? null : historyWindow,
          action: "rever_pagina",
        });
      }
    }
    const fatigue = creativeFatigue(input, until);
    if (fatigue) add(fatigue);
    const search = searchShare(input.days, window);
    if (search && search.lostBudget >= BUDGET_LOST_PCT)
      add({
        id: "budget_limited",
        tone: "info",
        title: "Verba limita as buscas",
        detail: `De ${period}, o anúncio apareceu em ${formatPercent(search.share)} das buscas possíveis e perdeu ${formatPercent(search.lostBudget)} por falta de verba.`,
        current: search.lostBudget,
        reference: BUDGET_LOST_PCT,
        unit: "percent",
        action: verdict === "boa" ? "aumentar_verba" : null,
      });
    if (search && search.lostRank >= RANK_LOST_PCT)
      add({
        id: "rank_lost",
        tone: verdict === "boa" ? "info" : "warn",
        title: "Perde a disputa nas buscas",
        detail: `De ${period}, a campanha perdeu ${formatPercent(search.lostRank)} das buscas possíveis por classificação: lance baixo, anúncio pouco relacionado à busca ou página fraca.`,
        current: search.lostRank,
        reference: RANK_LOST_PCT,
        unit: "percent",
        action: "trocar_criativo",
      });
  }

  // --- Verba do mês (do cliente; não muda o veredito da campanha) -----------
  const p = input.pacing;
  if (p && p.projected !== null && (p.status === "over" || p.status === "under")) {
    add({
      id: "pacing",
      tone: "info",
      title: p.status === "over" ? "Verba do mês acima do ritmo" : "Verba do mês abaixo do ritmo",
      detail: `O cliente gastou ${money(p.spent)} em ${p.daysElapsed} dias. Neste ritmo, fecha o mês em ${money(p.projected)}, ${formatPercent(p.projectedPct)} da verba de ${money(p.monthlyBudget)}.`,
      current: p.projected,
      reference: p.monthlyBudget,
      unit: "money",
      changePct: changePct(p.projected, p.monthlyBudget),
      window: p.window,
      action: p.status === "over" ? "reduzir_verba" : null,
    });
  }

  const rec = recommend({ platform, verdict, signals, ratioValue, resultType, basis, pacing: p });
  return {
    date: until,
    verdict,
    basis,
    summary,
    signals,
    ...rec,
    numbers: {
      window,
      historyWindow,
      current,
      history,
      accountHistory,
      referenceCost,
      referenceRoas,
      ratio: ratioValue,
    },
  };
}

type NewSignal = Omit<Signal, "tone"> & { tone: Signal["tone"] };

/** Custo por resultado subindo N dias seguidos (N altas, N+1 dias). Dia com gasto e sem resultado conta como alta. */
function worseningStreak(input: EvaluationInput, until: string): NewSignal | null {
  const n = input.thresholds.worseningDays;
  const window = windowEnding(until, n + 1);
  const byDate = new Map(input.days.map((d) => [d.date, d]));
  const costs: number[] = [];
  for (let i = 0; i <= n; i++) {
    const d = byDate.get(addDays(window.since, i));
    if (!d || d.spend <= 0) return null;
    // O primeiro dia precisa de um custo real; "sem resultado" repetido não é piora nova.
    const value = d.results > 0 ? d.spend / d.results : Infinity;
    if (i > 0 && !(value > costs[i - 1]!)) return null;
    costs.push(value);
  }
  const money = (v: number) => (Number.isFinite(v) ? formatMoney(v, input.currency) : "sem resultado");
  const last = costs[n]!;
  const change = Number.isFinite(last) ? changePct(last, costs[0]!) : null;
  // Altas de centavos não são tendência.
  if (change !== null && change < 10) return null;
  return {
    id: "worsening",
    tone: "warn",
    title: `Piorando há ${n} dias seguidos`,
    detail: `${costLabel(input.resultType)} por dia de ${windowLabel(window)}: ${costs.map(money).join(", ")}.`,
    current: Number.isFinite(last) ? last : null,
    reference: costs[0]!,
    unit: "money",
    changePct: change,
    window: windowEnding(until, 1),
    referenceWindow: windowEnding(window.since, 1),
    action: null,
  };
}

/** Dois dias com gasto normal e nenhum resultado, numa campanha que vinha convertendo. */
function suddenZero(input: EvaluationInput, until: string, referenceCost: number | null): NewSignal | null {
  const window = windowEnding(until, SUDDEN_ZERO_DAYS);
  const before = windowEnding(addDays(window.since, -1), 14);
  const now = sumDays(input.days, window);
  const past = sumDays(input.days, before);
  const usual = past.results >= input.thresholds.minResults ? past.cpa : null;
  if (now.results > 0 || now.spend <= 0 || usual === null || referenceCost === null) return null;
  const expected = now.spend / usual;
  if (expected < EXPECTED_FOR_SUDDEN_ZERO) return null;
  return {
    id: "sudden_zero",
    tone: "bad",
    title: "Resultados pararam de repente",
    detail: `${formatMoney(now.spend, input.currency)} de ${windowLabel(window)} e nenhum resultado. No custo de ${windowLabel(before)} (${formatMoney(usual, input.currency)}), o esperado era cerca de ${formatCount(Math.round(expected))}. Confira o registro de conversões, o pagamento e os anúncios recusados.`,
    current: 0,
    reference: Math.round(expected * 10) / 10,
    unit: "count",
    changePct: -100,
    window,
    referenceWindow: before,
    action: "verificar_rastreamento",
  };
}

/** Frequência subindo enquanto o CTR cai: as mesmas pessoas já viram o anúncio demais. */
function creativeFatigue(input: EvaluationInput, until: string): NewSignal | null {
  const t = input.thresholds;
  const { current: reach, previous: reachBefore } = input.reach7d;
  if (!reach || !reachBefore) return null;
  const window = windowEnding(until, 7);
  const before = windowEnding(addDays(window.since, -1), 7);
  const now = sumDays(input.days, window);
  const past = sumDays(input.days, before);
  if (now.impressions < MIN_IMPRESSIONS || past.impressions < MIN_IMPRESSIONS) return null;
  const frequency = now.impressions / reach;
  const frequencyBefore = past.impressions / reachBefore;
  const rise = changePct(frequency, frequencyBefore)!;
  const ctrChange = changePct(now.ctr, past.ctr);
  if (frequency < t.minFrequency || rise < t.frequencyRisePct || ctrChange === null || ctrChange > -t.frequencyRisePct)
    return null;
  return {
    id: "fatigue",
    tone: "warn",
    title: "Criativo cansado",
    detail: `Cada pessoa viu o anúncio ${formatDecimal(frequency, 1)} vezes de ${windowLabel(window)}, contra ${formatDecimal(frequencyBefore, 1)} de ${windowLabel(before)} (${formatChange(rise)}). O CTR foi de ${formatPercent(past.ctr, 2)} para ${formatPercent(now.ctr, 2)} (${formatChange(ctrChange)}).`,
    current: frequency,
    reference: frequencyBefore,
    unit: "count",
    changePct: rise,
    window,
    referenceWindow: before,
    action: "trocar_criativo",
  };
}

/** Do que mais trava para o que menos trava: rastreamento quebrado engana todos os outros sinais. */
const CAUSE_ORDER: SignalId[] = [
  "sudden_zero",
  "value_missing",
  "delivery_issue",
  "conversion_drop",
  "fatigue",
  "low_ctr",
  "cpm_rise",
  "rank_lost",
];

/** Numa campanha boa, estes sinais são contexto, não motivo para mexer. */
const IGNORED_WHEN_GOOD: SignalId[] = ["cpm_rise", "rank_lost"];

const causeText = (p: PlatformInfo): Partial<Record<SignalId, string>> => ({
  sudden_zero: `Confira se ${p.tracking} registra conversões, se o pagamento da conta está em dia e se algum anúncio foi recusado. Não mexa na verba antes disso.`,
  value_missing: `Configure ${p.tracking} para enviar o valor e a moeda em cada compra.`,
  delivery_issue: `Abra ${p.manager}, corrija ou troque o anúncio com problema e envie para nova análise.`,
  conversion_drop:
    "Abra a página no celular, teste o formulário até o fim e confira o tempo de resposta do atendimento.",
  fatigue: "Coloque um criativo novo, com outra imagem e outro começo. O público atual já viu demais o anúncio.",
  low_ctr: "Teste um criativo novo com a oferta mais clara na primeira linha e na imagem.",
  cpm_rise: "Amplie o público ou inclua mais posicionamentos para fugir do leilão mais disputado.",
  rank_lost:
    "Aproxime os títulos do anúncio das palavras buscadas, leve para uma página sobre o mesmo assunto e negative os termos que não vendem.",
});

function recommend(o: {
  platform: PlatformInfo;
  verdict: Verdict;
  signals: Signal[];
  ratioValue: number | null;
  resultType: ResultType;
  basis: Basis;
  pacing: Pacing | null;
}): { action: ActionType; recommendation: string } {
  const cause = CAUSE_ORDER.map((id) => o.signals.find((s) => s.id === id)).find(Boolean);
  const byCause = cause
    ? { action: cause.action ?? ("aguardar" as ActionType), recommendation: causeText(o.platform)[cause.id]! }
    : null;
  const max = `${MAX_BUDGET_CHANGE_PCT}%`;

  if (o.verdict === "sem_dados") {
    if (byCause) return byCause;
    if (o.basis === "none" && o.signals.some((s) => s.id === "no_reference"))
      return { action: "aguardar", recommendation: "Defina a meta do cliente na aba Tráfego para ter o veredito já." };
    return {
      action: "aguardar",
      recommendation: "Deixe a campanha como está e olhe de novo quando houver dados suficientes.",
    };
  }
  if (o.verdict === "boa") {
    if (byCause && !IGNORED_WHEN_GOOD.includes(cause!.id)) return byCause;
    if (o.signals.some((s) => s.id === "budget_limited") && o.pacing?.status !== "over")
      return {
        action: "aumentar_verba",
        recommendation: `O custo está bom e há buscas perdidas por falta de verba. Aumente a verba em até ${max} e espere 3 dias antes de mexer de novo.`,
      };
    if (o.ratioValue !== null && o.ratioValue <= 0.8 && o.pacing?.status !== "over")
      return {
        action: "aumentar_verba",
        recommendation: `Há folga em relação à referência. Aumente a verba em até ${max} e espere 3 dias antes de mexer de novo.`,
      };
    return { action: "aguardar", recommendation: "Mantenha como está. Nenhuma mudança necessária agora." };
  }
  if (byCause) return byCause;
  if (o.signals.some((s) => s.id === "zero_results"))
    return {
      action: "pausar",
      recommendation: "Pause a campanha e reveja oferta, público e página antes de gastar mais.",
    };
  if (o.verdict === "ruim")
    return {
      action: "reduzir_verba",
      recommendation: `Reduza a verba em até ${max} e passe o valor para a campanha com o melhor custo.`,
    };
  return {
    action: "aguardar",
    recommendation: "Observe por mais 3 dias antes de mexer. Se passar do limite, reduza a verba.",
  };
}
