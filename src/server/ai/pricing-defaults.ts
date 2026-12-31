/**
 * Tarifas padrão inseridas ao criar uma organização, com a fonte de cada uma. O administrador pode
 * cadastrar novas tarifas em Custos e consumo; a vigente é a mais recente.
 */
export const DEFAULT_PRICES: Array<{
  provider: string;
  model: string;
  inputUsdPerMtok: string;
  outputUsdPerMtok: string;
  cacheReadUsdPerMtok: string | null;
  cacheWriteUsdPerMtok: string | null;
  source: string;
  /** Início da vigência (ISO). Sem valor: a partir da criação da organização. */
  effectiveFrom?: string;
}> = [
  {
    provider: "anthropic",
    model: "claude-opus-5-5",
    inputUsdPerMtok: "4.00",
    outputUsdPerMtok: "20.00",
    cacheReadUsdPerMtok: "0.20",
    cacheWriteUsdPerMtok: "5.00",
    source:
      "Preços públicos Anthropic para Claude Opus 5.5 (US$4 entrada / US$20 saída / US$0,20 leitura de cache por milhão de tokens; escrita de cache = 1,25× entrada, TTL 5 min). Conferir em https://platform.claude.com/docs/en/about-claude/pricing",
  },
  // Modelos para os quais o fallback do servidor ("default") pode encaminhar uma
  // solicitação recusada. Sem tarifa de cache cadastrada: leitura e escrita de
  // cache são contadas pelo preço de entrada (estimativa conservadora).
  ...(["claude-opus-5", "claude-opus-4-8"] as const).map((model) => ({
    provider: "anthropic",
    model,
    inputUsdPerMtok: "5.00",
    outputUsdPerMtok: "25.00",
    cacheReadUsdPerMtok: null,
    cacheWriteUsdPerMtok: null,
    source: `Preços públicos Anthropic para ${model} (US$5 entrada / US$25 saída por milhão de tokens), usados quando o fallback do servidor atende uma solicitação recusada. Cache sem tarifa própria cadastrada: cobrado como entrada. Conferir em https://platform.claude.com/docs/en/about-claude/pricing`,
  })),
  // OpenAI. A página oficial de preços não estava acessível ao cadastrar estas
  // tarifas; os valores vêm de agregadores de outubro de 2026 e devem ser
  // conferidos em https://openai.com/api/pricing (ajuste em Custos e consumo).
  // Cache sem tarifa cadastrada: cobrado como entrada (estimativa conservadora).
  ...(
    [
      ["gpt-6.1-sol", "2.00", "10.00", null],
      ["gpt-6.1-terra", "1.00", "5.00", null],
      ["gpt-6-astra", "10.00", "50.00", "1.00"],
    ] as const
  ).map(([model, input, output, cacheRead]) => ({
    provider: "openai",
    model,
    inputUsdPerMtok: input,
    outputUsdPerMtok: output,
    cacheReadUsdPerMtok: cacheRead,
    cacheWriteUsdPerMtok: null,
    source: `Tarifa de ${model} publicada por agregadores em out/2026 (US$${input} entrada / US$${output} saída por milhão de tokens${cacheRead ? `; US$${cacheRead} entrada em cache` : ""}). Conferir em https://openai.com/api/pricing e ajustar aqui se diferir.`,
  })),
  // Páginas oficiais lidas em 29/12/2026 (iguais às da migration 0009).
  // O Sonnet 5.5 e o Sonnet 5 atendem recusas do Sonnet 5.6 pelo fallback do servidor.
  ...(
    [
      ["claude-opus-5-6", "4.00", "20.00", "0.20", "5.00", ""],
      ["claude-sonnet-5-6", "2.00", "10.00", "0.10", "2.50", ""],
      ["claude-sonnet-5-5", "2.00", "10.00", "0.10", "2.50", " (reserva do Sonnet 5.6 em recusas)"],
      ["claude-sonnet-5", "2.00", "10.00", "0.20", "2.50", " (reserva do Sonnet 5.6 em recusas)"],
      [
        "claude-haiku-5-5",
        "0.10",
        "0.50",
        "0.01",
        "0.125",
        ", para pedidos de até 100 mil tokens (acima disso custa 5 vezes mais)",
      ],
    ] as const
  ).map(([model, input, output, cacheRead, cacheWrite, note]) => ({
    provider: "anthropic",
    model,
    inputUsdPerMtok: input,
    outputUsdPerMtok: output,
    cacheReadUsdPerMtok: cacheRead,
    cacheWriteUsdPerMtok: cacheWrite,
    source: `Página oficial da Anthropic, lida em 29/12/2026${note}: https://platform.claude.com/docs/en/about-claude/pricing`,
  })),
  {
    provider: "muse",
    model: "muse-spark-1.3",
    inputUsdPerMtok: "1.25",
    outputUsdPerMtok: "4.25",
    cacheReadUsdPerMtok: "0.15",
    cacheWriteUsdPerMtok: null,
    source: "Página oficial da Meta, lida em 29/12/2026: https://dev.meta.ai/docs/pricing-rate-limits",
  },
  // A vigência da primeira é fixa (e não "agora"): numa organização criada em
  // 2027, a tarifa de 2026 não pode passar por mais recente que a de 2027.
  ...(
    [
      ["0.75", "3.75", "0.075", "2026-01-01T00:00:00Z", "preço até 31/12/2026"],
      ["1.50", "7.50", "0.15", "2027-01-01T00:00:00Z", "preço a partir de 01/01/2027"],
    ] as const
  ).map(([input, output, cacheRead, effectiveFrom, note]) => ({
    provider: "gemini",
    model: "gemini-3.8-flash",
    inputUsdPerMtok: input,
    outputUsdPerMtok: output,
    cacheReadUsdPerMtok: cacheRead,
    cacheWriteUsdPerMtok: null,
    source: `Página oficial do Google, lida em 29/12/2026, ${note}: https://aistudio.google.com/docs/pricing`,
    effectiveFrom,
  })),
  // Imagem e vídeo (iguais às da migration 0018). A saída é a imagem ou o vídeo.
  ...(
    [
      [
        "gemini",
        "gemini-nano-banana-3",
        "1.50",
        "30.00",
        "Página oficial do Google, lida em 31/12/2026 (saída = imagem; cerca de US$ 0,05 por imagem em 2K): https://aistudio.google.com/docs/pricing",
      ],
      [
        "gemini",
        "gemini-omni-1.2-flash",
        "1.50",
        "12.00",
        "Página oficial do Google, lida em 31/12/2026 (saída = vídeo; 5.792 tokens por segundo em 720p, cerca de US$ 0,07 por segundo): https://aistudio.google.com/docs/pricing",
      ],
      [
        "openai",
        "gpt-image-2.6-flare",
        "8.00",
        "30.00",
        "Página oficial da OpenAI, lida em 31/12/2026 (entrada de imagem US$ 8, de texto US$ 5; saída = imagem): https://developers.openai.com/api/docs/pricing",
      ],
    ] as const
  ).map(([provider, model, input, output, source]) => ({
    provider,
    model,
    inputUsdPerMtok: input,
    outputUsdPerMtok: output,
    cacheReadUsdPerMtok: null,
    cacheWriteUsdPerMtok: null,
    source,
  })),
];
