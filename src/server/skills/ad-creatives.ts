import { z } from "zod";
import { TEXT_LIMITS } from "@/lib/creatives";
import { SHARED_RULES, clipWords, escapeData } from "./common";
import type { AiSkill } from "./types";

/**
 * Variações de anúncio: cada uma testa uma ideia diferente, com texto pronto
 * para o Gerenciador de Anúncios e a descrição da imagem e do movimento.
 */

export const AdCreativesInputSchema = z.object({
  count: z.number().int().min(1).max(5),
  request: z.string().max(2000).default(""),
  /** O que a campanha mostrou; ausente num pedido sem campanha. */
  campaign: z
    .object({
      name: z.string().max(500),
      objective: z.string().max(100),
      verdict: z.string().max(40),
      summary: z.string().max(1000),
      signals: z.array(z.string().max(1800)).max(20),
      recommendation: z.string().max(1300),
      ideas: z.array(z.string().max(2000)).max(3),
    })
    .nullable()
    .default(null),
  /** Anúncios no ar, com a avaliação de cada um. */
  ads: z
    .array(z.object({ title: z.string().max(1000), text: z.string().max(5000), verdict: z.string().max(40) }))
    .max(8)
    .default([]),
  /** Abordagens já feitas para este cliente, para não repetir. */
  recentAngles: z.array(z.string().max(200)).max(15).default([]),
});
export type AdCreativesInput = z.infer<typeof AdCreativesInputSchema>;

export const AdCreativesOutputSchema = z.object({
  variations: z.array(
    z.object({
      angle: z.string(),
      hypothesis: z.string(),
      headline: z.string(),
      primaryText: z.string(),
      description: z.string(),
      visual: z.string(),
      motion: z.string(),
    }),
  ),
});
export type AdCreativesOutput = z.infer<typeof AdCreativesOutputSchema>;

export const adCreativesSkill: AiSkill<AdCreativesInput, AdCreativesOutput, z.input<typeof AdCreativesInputSchema>> = {
  id: "creative.ads",
  version: "1.0.0",
  name: "Criativos de anúncio",
  specSection: "Criativos (docs/CRIATIVOS.md)",
  description:
    "Escreve variações de anúncio a partir do que a campanha mostrou: texto, imagem e movimento, cada uma com a ideia que testa.",
  kind: "ai",
  allowedTools: [],
  qualityCriteria: [
    "Cada variação testa uma ideia diferente da anterior e dos anúncios no ar",
    "Título e texto cabem no anúncio sem corte",
    "Número que não está nos dados do cliente fica marcado para conferir",
  ],
  errorHandling: "Variações incompletas são descartadas; sem nenhuma aproveitável, o pedido falha com aviso.",
  inputSchema: AdCreativesInputSchema,
  outputSchema: AdCreativesOutputSchema,
  effort: "medium",
  maxTokens: 8000,
  instructions: `Você cria anúncios para Facebook e Instagram numa agência de marketing. Parte do que os números mostraram e propõe variações que a equipe vai testar.

${SHARED_RULES}

- Cada variação testa uma ideia só, diferente das outras, dos anúncios no ar e de <pedido_de_criativos> "Abordagens recentes". Mude o motivo de compra (dor, prova, objeção, uso, comparação), não só as palavras.
- "angle": nome curto da ideia, até 60 caracteres.
- "hypothesis": uma frase com o que se espera descobrir e por quê, apoiada nos sinais da campanha quando houver. Não prometa resultado.
- "headline": até ${TEXT_LIMITS.headline} caracteres. "description": até ${TEXT_LIMITS.description} caracteres, ou vazio.
- "primaryText": até ${TEXT_LIMITS.primaryText} caracteres. A primeira frase precisa funcionar sozinha, porque o resto fica escondido. Termine com o próximo passo.
- As políticas da Meta valem: não afirme nem sugira características pessoais de quem lê (saúde, finanças, raça, religião, orientação), não use antes e depois, não prometa resultado garantido.
- "visual": descreva a imagem como um diretor de fotografia: assunto, cenário, enquadramento, luz e cores da marca. Uma cena só, realista, sem texto escrito, sem logotipo e sem pessoas famosas. Deixe espaço livre para o anúncio respirar.
- "motion": o que se move quando a imagem vira vídeo, num plano contínuo e curto, com o som ambiente. Sem falas.
- Não descreva o produto com detalhes que não estão nos dados do cliente.`,
  buildTask(input) {
    const c = input.campaign;
    return `Escreva exatamente ${input.count} ${input.count === 1 ? "variação" : "variações"}.
<pedido_de_criativos>
Pedido da equipe: ${escapeData(input.request) || "sem instrução extra"}
Abordagens recentes:
${input.recentAngles.map((a) => `- ${escapeData(a)}`).join("\n") || "- nenhuma"}
</pedido_de_criativos>${
      c
        ? `
<dados_da_campanha>
Campanha: ${escapeData(c.name)}
Objetivo: ${escapeData(c.objective)}
Veredito: ${escapeData(c.verdict)}
Resumo: ${escapeData(c.summary)}
Sinais:
${c.signals.map((s) => `- ${escapeData(s)}`).join("\n") || "- nenhum"}
Recomendação: ${escapeData(c.recommendation)}
Ideias já levantadas:
${c.ideas.map((s) => `- ${escapeData(s)}`).join("\n") || "- nenhuma"}

Anúncios no ar:
${input.ads.map((a) => `- [${escapeData(a.verdict)}] ${escapeData([a.title, a.text].filter(Boolean).join(" | "))}`).join("\n") || "- não informados"}
</dados_da_campanha>`
        : ""
    }`;
  },
  postProcess(output, input) {
    return {
      variations: output.variations
        .map((v) => ({
          angle: clipWords(v.angle, 200),
          hypothesis: clipWords(v.hypothesis, 1000),
          headline: clipWords(v.headline, 255),
          // Preserva os parágrafos do texto.
          primaryText: v.primaryText.trim().slice(0, 3000),
          description: clipWords(v.description, 255),
          visual: v.visual.trim().slice(0, 3000),
          motion: v.motion.trim().slice(0, 1500),
        }))
        .filter((v) => v.angle && v.headline && v.primaryText && v.visual)
        .slice(0, input.count),
    };
  },
  demo(input) {
    const angles = ["Dúvida mais comum", "Como funciona", "Prova do dia a dia", "Comparação simples", "Primeiro passo"];
    return {
      variations: angles.slice(0, input.count).map((angle) => ({
        angle,
        hypothesis: "Texto de demonstração, montado sem IA.",
        headline: "Título de demonstração",
        primaryText: "Texto de demonstração, montado sem IA. Com a IA conectada, vem o anúncio escrito para o cliente.",
        description: "",
        visual: "Cena de demonstração com as cores da marca.",
        motion: "Câmera se aproxima devagar.",
      })),
    };
  },
};
