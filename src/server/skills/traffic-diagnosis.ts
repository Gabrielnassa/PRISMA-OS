import { z } from "zod";
import { formatCount, formatDecimal, formatMoney, formatPercent, formatRoas } from "@/lib/ads/format";
import { windowLabel } from "@/lib/ads/dates";
import type { MetricTotals } from "@/lib/ads/metrics";
import { costLabel, RESULT_LABELS, type ResultType } from "@/lib/ads/results";
import {
  ACTION_LABELS,
  ACTION_TYPES,
  MAX_BUDGET_CHANGE_PCT,
  type ActionType,
  type Evaluation,
  type Signal,
} from "@/lib/ads/verdict";
import { SHARED_RULES, escapeData } from "./common";
import type { AiSkill } from "./types";

/**
 * Explicação de um diagnóstico de campanha. O veredito e os números já vêm
 * calculados por regras; a IA só explica, ordena até três ações e sugere
 * criativos. O código confere a resposta: número que não está na entrada ou
 * mudança de verba acima de 20% elimina o trecho.
 */

export const TrafficDiagnosisInputSchema = z.object({
  campaign: z.string().max(500),
  objective: z.string().max(100),
  result: z.string().max(60),
  verdict: z.string().max(40),
  summary: z.string().max(1000),
  /** Números já formatados, com o nome de cada um. */
  numbers: z.array(z.object({ label: z.string().max(120), value: z.string().max(80) })).max(40),
  signals: z.array(z.object({ title: z.string().max(200), detail: z.string().max(1500) })).max(20),
  recommendation: z.string().max(1200),
  creatives: z.array(z.object({ title: z.string().max(1000), text: z.string().max(5000) })).max(5),
});
export type TrafficDiagnosisInput = z.infer<typeof TrafficDiagnosisInputSchema>;

export const TrafficDiagnosisOutputSchema = z.object({
  explanation: z.string(),
  actions: z.array(
    z.object({
      type: z.enum(ACTION_TYPES),
      rationale: z.string(),
      expectedEffect: z.string(),
      /** Só em reduzir_verba e aumentar_verba: porcentagem da mudança, sem sinal. Nas outras, 0. */
      budgetChangePct: z.number(),
    }),
  ),
  ideas: z.array(z.object({ title: z.string(), hook: z.string(), brief: z.string() })),
});
export type TrafficDiagnosisOutput = z.infer<typeof TrafficDiagnosisOutputSchema>;

const MAX_ACTIONS = 3;
const MAX_IDEAS = 3;

/** Monta a entrada da skill: só o que as regras calcularam, já com moeda e unidade. */
export function buildTrafficInput(o: {
  campaignName: string;
  objective: string;
  resultType: ResultType;
  currency: string;
  verdict: string;
  summary: string;
  signals: Signal[];
  numbers: Evaluation["numbers"];
  recommendation: string;
  creatives: Array<{ title: string; text: string }>;
}): TrafficDiagnosisInput {
  const { numbers: n, currency } = o;
  const totals = (t: MetricTotals, when: string) =>
    [
      [`Gasto, ${when}`, formatMoney(t.spend, currency)],
      [`Resultados (${RESULT_LABELS[o.resultType].many}), ${when}`, formatCount(t.results)],
      [`${costLabel(o.resultType)}, ${when}`, formatMoney(t.cpa, currency)],
      [`Impressões, ${when}`, formatCount(t.impressions)],
      [`Cliques no link, ${when}`, formatCount(t.linkClicks)],
      [`CTR, ${when}`, formatPercent(t.ctr, 2)],
      [`CPC, ${when}`, formatMoney(t.cpc, currency)],
      [`CPM, ${when}`, formatMoney(t.cpm, currency)],
      ...(o.resultType === "purchase" ? [[`ROAS, ${when}`, formatRoas(t.roas)]] : []),
    ].map(([label, value]) => ({ label: label!, value: value! }));
  return {
    campaign: o.campaignName.slice(0, 500),
    objective: o.objective.slice(0, 100),
    result: RESULT_LABELS[o.resultType].many,
    verdict: o.verdict,
    summary: o.summary,
    numbers: [
      ...totals(n.current, windowLabel(n.window)),
      ...(n.history.spend > 0 ? totals(n.history, windowLabel(n.historyWindow)) : []),
      ...(n.referenceCost !== null
        ? [{ label: "Custo de referência", value: formatMoney(n.referenceCost, currency) }]
        : []),
      ...(n.referenceRoas !== null ? [{ label: "ROAS de meta", value: formatRoas(n.referenceRoas) }] : []),
      ...(n.ratio !== null ? [{ label: "Vezes a referência", value: `${formatDecimal(n.ratio, 2)}x` }] : []),
    ].filter((x) => x.value !== "—"),
    signals: o.signals.map((s) => ({ title: s.title, detail: s.detail })),
    recommendation: o.recommendation,
    creatives: o.creatives.map((c) => ({ title: c.title.slice(0, 1000), text: c.text.slice(0, 5000) })),
  };
}

// ---------------------------------------------------------------------------
// Conferência da resposta
// ---------------------------------------------------------------------------

/** Números escritos num texto, em português ("1.234,56", "12,5") ou com ponto decimal ("12.5"). */
export function numbersIn(text: string): number[] {
  return (text.match(/\d+(?:[.,]\d+)*/g) ?? []).map((raw) => {
    let s = raw;
    if (s.includes(",")) s = s.replace(/\./g, "").replace(",", ".").replace(/,/g, "");
    else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, "");
    else if ((s.match(/\./g) ?? []).length > 1) s = s.replace(/\./g, "");
    return Number(s);
  });
}

/** Números que a IA pode citar: os que estão na entrada, em qualquer campo. */
export function allowedNumbers(input: TrafficDiagnosisInput): Set<number> {
  const texts = [
    input.campaign,
    input.objective,
    input.summary,
    input.recommendation,
    ...input.numbers.flatMap((n) => [n.label, n.value]),
    ...input.signals.flatMap((s) => [s.title, s.detail]),
    ...input.creatives.flatMap((c) => [c.title, c.text]),
  ];
  return new Set(texts.flatMap(numbersIn));
}

const BUDGET: readonly ActionType[] = ["reduzir_verba", "aumentar_verba"];
/** "Dobrar" e "metade" passam do limite sem usar algarismos. */
const BIG_CHANGE = /\b(dobr\w*|duplic\w*|triplic\w*|metade|quadruplic\w*)\b/i;

/** "Reduza a verba em 40%", "corte 40% do orçamento": a porcentagem pode até existir nos dados, mas a mudança não. */
const BUDGET_MOVES = [
  /(?:aument|reduz|sub[ai]|cort|diminu|baix|elev)\w*[^.;]*?\b(?:verba|orçamento)\b[^.;]*?\b(?:em|por|até)\s+(\d+(?:[.,]\d+)?)\s*%/gi,
  /(?:aument|reduz|sub[ai]|cort|diminu|baix|elev)\w*\s+(?:cerca de\s+|até\s+|em\s+)?(\d+(?:[.,]\d+)?)\s*%\s+(?:d?[aeo]\s+)?(?:verba|orçamento)\b/gi,
];
const movesTooMuch = (text: string) =>
  BUDGET_MOVES.some((re) =>
    [...text.matchAll(re)].some((m) => Number(m[1]!.replace(",", ".")) > MAX_BUDGET_CHANGE_PCT),
  );

/**
 * Fica só com o que passa na conferência. Explicação com número desconhecido
 * vira texto vazio (o serviço trata como resposta recusada); ações e ideias
 * inválidas saem da lista.
 */
export function checkTrafficOutput(
  output: TrafficDiagnosisOutput,
  input: TrafficDiagnosisInput,
): TrafficDiagnosisOutput {
  const allowed = allowedNumbers(input);
  const known = (text: string, extra: number[] = []) =>
    !movesTooMuch(text) && numbersIn(text).every((n) => allowed.has(n) || extra.includes(n));
  const actions = output.actions
    .filter((a) => {
      const pct = a.budgetChangePct;
      const text = `${a.rationale} ${a.expectedEffect}`;
      if (!a.rationale.trim()) return false;
      if (BUDGET.includes(a.type)) {
        if (!(pct > 0 && pct <= MAX_BUDGET_CHANGE_PCT) || BIG_CHANGE.test(text)) return false;
        return known(text, [pct]);
      }
      return known(text);
    })
    .map((a) => (BUDGET.includes(a.type) ? a : { ...a, budgetChangePct: 0 }))
    // Uma ação de cada tipo: a primeira é a mais importante.
    .filter((a, i, list) => list.findIndex((x) => x.type === a.type) === i)
    .slice(0, MAX_ACTIONS);
  const explanation = output.explanation.trim();
  return {
    explanation: explanation && known(explanation) ? explanation : "",
    actions,
    ideas: output.ideas
      .filter((i) => i.title.trim() && i.brief.trim() && known(`${i.title} ${i.hook} ${i.brief}`))
      .slice(0, MAX_IDEAS),
  };
}

export const trafficDiagnosisSkill: AiSkill<
  TrafficDiagnosisInput,
  TrafficDiagnosisOutput,
  z.input<typeof TrafficDiagnosisInputSchema>
> = {
  id: "traffic.diagnosis",
  version: "1.0.0",
  name: "Diagnóstico de campanha",
  specSection: "Campanhas (docs/CAMPANHAS.md)",
  description:
    "Explica o veredito de uma campanha, já calculado por regras, e sugere até três ações em ordem e ideias de criativo.",
  kind: "ai",
  allowedTools: [],
  qualityCriteria: [
    "Só cita números que estão nos dados da campanha",
    `Nunca sugere mudar a verba em mais de ${MAX_BUDGET_CHANGE_PCT}% de uma vez`,
    "Ações em ordem de importância, cada uma com motivo e efeito esperado",
  ],
  errorHandling:
    "O código confere cada número e cada mudança de verba; o que não passa é descartado e o diagnóstico por regras continua valendo.",
  inputSchema: TrafficDiagnosisInputSchema,
  outputSchema: TrafficDiagnosisOutputSchema,
  effort: "medium",
  maxTokens: 6000,
  instructions: `Você é o analista de tráfego pago de uma agência. O veredito e os números da campanha já foram calculados; você explica o que eles mostram e o que fazer primeiro.

${SHARED_RULES}

- Use somente os números que estão em <dados_da_campanha>, escritos do mesmo jeito. Não calcule números novos, não arredonde e não cite médias de mercado. Para quantidades suas (dias de teste, número de versões), escreva sem algarismos ou não escreva.
- Não contradiga o veredito. Se faltam dados, diga que é cedo e o que esperar.
- "explanation": duas a quatro frases curtas, em linguagem que o dono do negócio entende. Explique siglas na primeira vez.
- "actions": até três, da mais importante para a menos importante. "type" é um de: ${ACTION_TYPES.map((t) => `${t} (${ACTION_LABELS[t].toLowerCase()})`).join(", ")}. "rationale" diz por que, com os números; "expectedEffect" diz o que deve melhorar, sem prometer resultado.
- Em reduzir_verba e aumentar_verba, "budgetChangePct" é a mudança em porcentagem, de 5 a ${MAX_BUDGET_CHANGE_PCT}. Nunca sugira mais de ${MAX_BUDGET_CHANGE_PCT}% de uma vez. Nas outras ações, use 0.
- "ideas": até três ideias de criativo novo, só quando o criativo fizer parte do problema ou o veredito for bom e houver espaço para testar. "title" é um título de trabalho, "hook" é a primeira frase da peça e "brief" diz a mensagem, a imagem e a chamada. Não repita a abordagem dos anúncios atuais.`,
  buildTask(input) {
    return `Explique o diagnóstico desta campanha.
<dados_da_campanha>
Campanha: ${escapeData(input.campaign)}
Objetivo: ${escapeData(input.objective)}
Resultado buscado: ${escapeData(input.result)}
Veredito: ${escapeData(input.verdict)}
Resumo: ${escapeData(input.summary)}

Números:
${input.numbers.map((n) => `- ${escapeData(n.label)}: ${escapeData(n.value)}`).join("\n") || "- nenhum"}

Sinais encontrados pelas regras:
${input.signals.map((s) => `- ${escapeData(s.title)}: ${escapeData(s.detail)}`).join("\n") || "- nenhum"}

Recomendação das regras: ${escapeData(input.recommendation)}

Anúncios atuais:
${input.creatives.map((c) => `- ${escapeData([c.title, c.text].filter(Boolean).join(" | "))}`).join("\n") || "- não informados"}
</dados_da_campanha>`;
  },
  postProcess: checkTrafficOutput,
  demo(input) {
    return {
      explanation: `Texto de demonstração, montado sem IA. ${input.summary}`,
      actions: [
        {
          type: "aguardar",
          rationale: input.recommendation,
          expectedEffect: "Exemplo de efeito esperado; com a IA conectada, vem a análise da campanha.",
          budgetChangePct: 0,
        },
      ],
      ideas: [
        {
          title: "Ideia de demonstração",
          hook: "Comece pela dúvida que o cliente mais ouve.",
          brief: "Mostre a resposta em uma imagem simples, com a chamada para o atendimento.",
        },
      ],
    };
  },
};
