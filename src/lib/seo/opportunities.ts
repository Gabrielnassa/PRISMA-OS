/**
 * O que melhorar na busca do Google, por regras fixas sobre os números do
 * Search Console. Sem banco e sem relógio: a mesma entrada dá a mesma saída.
 * Nada aqui estima cliques futuros: só compara o site com ele mesmo.
 */

export interface SeoRow {
  value: string;
  clicks: number;
  impressions: number;
  position: number | null;
  prevClicks: number;
  prevImpressions: number;
  prevPosition: number | null;
  /** Só nas buscas: páginas que aparecem nela, da maior para a menor. */
  pages: Array<{ url: string; clicks: number; impressions: number }>;
}

export const OPPORTUNITY_KINDS = ["falling", "low_ctr", "climb", "split", "content"] as const;
export type OpportunityKind = (typeof OPPORTUNITY_KINDS)[number];

export const OPPORTUNITY_INFO: Record<OpportunityKind, { title: string; action: string }> = {
  falling: {
    title: "Perdendo cliques",
    action: "Abra a página, confira se ela mudou ou saiu do ar e atualize o conteúdo.",
  },
  low_ctr: {
    title: "Aparece bem e recebe pouco clique",
    action: "Reescreva o título e a descrição da página para responder à busca.",
  },
  climb: {
    title: "Perto do topo",
    action: "Complete a página com o que falta sobre esta busca e aponte links internos para ela.",
  },
  split: {
    title: "Duas páginas disputam a mesma busca",
    action: "Escolha a página principal, junte o conteúdo nela e aponte a outra para lá.",
  },
  content: {
    title: "Sem página forte para a busca",
    action: "Crie um conteúdo dedicado a este assunto.",
  },
};

export interface Opportunity {
  kind: OpportunityKind;
  /** A busca, ou a página nas quedas de página. */
  subject: string;
  page: string | null;
  reason: string;
  impressions: number;
}

/** Abaixo disto a posição e o CTR são ruído. */
export const MIN_IMPRESSIONS = 50;
const MIN_CLICKS_BEFORE = 10;
const FALL = 0.3;
const TOP = 3;
const SECOND_PAGE = 15;
const LOW_CTR_POSITION = 5;
const SPLIT_SHARE = 0.25;
const PER_KIND = 5;

const squash = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

/** A pessoa já procurava pelo cliente: a busca contém o nome dele. */
export function isBrandQuery(query: string, clientName: string): boolean {
  const name = squash(clientName);
  return name.length >= 3 && squash(query).includes(name);
}

const int = (n: number) => n.toLocaleString("pt-BR");
export const formatPosition = (p: number | null) =>
  p === null ? "—" : p.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
export const formatPercent = (v: number | null, digits = 1) =>
  v === null
    ? "—"
    : `${(v * 100).toLocaleString("pt-BR", { minimumFractionDigits: digits, maximumFractionDigits: digits })}%`;

export const ctrOf = (r: { clicks: number; impressions: number }) => (r.impressions ? r.clicks / r.impressions : null);
/** Variação entre dois períodos; sem base de comparação, nulo. */
export const changeOf = (now: number, before: number) => (before > 0 ? (now - before) / before : null);

/** Caminho da página, sem o domínio. */
export function pagePath(url: string): string {
  try {
    const u = new URL(url);
    return decodeURI(`${u.pathname}${u.search}`) || "/";
  } catch {
    return url;
  }
}

/** Nome do site como as pessoas escrevem. */
export const siteName = (siteUrl: string) =>
  siteUrl
    .replace(/^sc-domain:/, "")
    .replace(/^https?:\/\//, "")
    .replace(/\/$/, "");

export function seoOpportunities(queries: SeoRow[], pages: SeoRow[], clientName: string): Opportunity[] {
  const out: Record<OpportunityKind, Opportunity[]> = { falling: [], low_ctr: [], climb: [], split: [], content: [] };
  // O CTR de quem já está no alto, sem as buscas pela marca (que sempre recebem muito clique).
  const high = queries.filter(
    (q) =>
      q.position !== null &&
      q.position <= LOW_CTR_POSITION &&
      q.impressions >= MIN_IMPRESSIONS &&
      !isBrandQuery(q.value, clientName),
  );
  const usual =
    high.length >= 3
      ? high.reduce((s, q) => s + q.clicks, 0) /
        Math.max(
          1,
          high.reduce((s, q) => s + q.impressions, 0),
        )
      : null;

  for (const p of pages) {
    if (p.prevClicks < MIN_CLICKS_BEFORE || p.clicks > p.prevClicks * (1 - FALL)) continue;
    out.falling.push({
      kind: "falling",
      subject: pagePath(p.value),
      page: p.value,
      reason: `De ${int(p.prevClicks)} para ${int(p.clicks)} cliques${
        p.position !== null && p.prevPosition !== null && p.position - p.prevPosition >= 0.5
          ? `; a posição foi de ${formatPosition(p.prevPosition)} para ${formatPosition(p.position)}`
          : p.impressions < p.prevImpressions * (1 - FALL)
            ? `; as aparições caíram de ${int(p.prevImpressions)} para ${int(p.impressions)}`
            : ""
      }.`,
      impressions: p.impressions,
    });
  }

  for (const q of queries) {
    if (q.impressions < MIN_IMPRESSIONS || q.position === null || isBrandQuery(q.value, clientName)) continue;
    const top = q.pages[0]?.url ?? null;
    const add = (kind: OpportunityKind, reason: string) =>
      out[kind].push({ kind, subject: q.value, page: top, reason, impressions: q.impressions });
    const seen = `${int(q.impressions)} aparições`;
    const second = q.pages[1];
    const total = q.pages.reduce((s, p) => s + p.impressions, 0);
    const ctr = ctrOf(q)!;
    // Cada busca entra num grupo só, pelo problema que vem antes dos outros.
    if (second && total > 0 && second.impressions / total >= SPLIT_SHARE)
      add(
        "split",
        `${pagePath(q.pages[0]!.url)} e ${pagePath(second.url)} dividem ${seen}. Posição média ${formatPosition(q.position)}.`,
      );
    else if (usual !== null && q.position <= LOW_CTR_POSITION && ctr < usual / 2)
      add(
        "low_ctr",
        `Posição ${formatPosition(q.position)}, ${seen} e CTR de ${formatPercent(ctr)}. O normal do site nessas posições é ${formatPercent(usual)}.`,
      );
    else if (q.position > TOP && q.position <= SECOND_PAGE)
      add("climb", `Posição ${formatPosition(q.position)}, com ${seen} e ${int(q.clicks)} cliques.`);
    else if (q.position > SECOND_PAGE) add("content", `${seen}, mas só na posição ${formatPosition(q.position)}.`);
  }
  return OPPORTUNITY_KINDS.flatMap((k) =>
    out[k].sort((a, b) => b.impressions - a.impressions || a.subject.localeCompare(b.subject)).slice(0, PER_KIND),
  );
}

/** Pedido de conteúdo a partir de uma busca, para a tela Criar. */
export const queryBriefing = (query: string) =>
  `Conteúdo para quem procura “${query}” no Google. Responda à dúvida logo no começo, com informação prática, e termine com um próximo passo claro.`;
