/** Colunas da tabela de campanhas e a definição de cada sigla, em português simples. */

export const COLUMNS = [
  { id: "gasto", label: "Gasto", help: null },
  { id: "resultados", label: "Resultados", help: null },
  {
    id: "cpa",
    label: "CPA",
    help: "Custo por resultado: gasto dividido pelos resultados. Quando o resultado é lead, chama-se CPL.",
  },
  { id: "meta", label: "Meta", help: null },
  {
    id: "tendencia",
    label: "Tendência",
    help: "Quanto o custo por resultado mudou em relação ao período anterior de mesmo tamanho.",
  },
  {
    id: "roas",
    label: "ROAS",
    help: "Retorno sobre o gasto: valor vendido dividido pelo gasto. 3,00x quer dizer 3 de venda para 1 de anúncio.",
  },
  { id: "ctr", label: "CTR", help: "De cada 100 vezes que o anúncio apareceu, quantas viraram clique no link." },
  { id: "cpc", label: "CPC", help: "Custo por clique no link: gasto dividido pelos cliques." },
  { id: "cpm", label: "CPM", help: "Custo para o anúncio aparecer mil vezes." },
  { id: "frequencia", label: "Frequência", help: "Quantas vezes, em média, cada pessoa viu o anúncio no período." },
  { id: "alcance", label: "Alcance", help: "Pessoas diferentes que viram o anúncio no período." },
  { id: "atualizado", label: "Atualizado", help: null },
] as const;

export type ColumnId = (typeof COLUMNS)[number]["id"];
export const COLUMN_IDS = COLUMNS.map((c) => c.id) as ColumnId[];
export const DEFAULT_COLUMNS: ColumnId[] = [
  "gasto",
  "resultados",
  "cpa",
  "meta",
  "tendencia",
  "ctr",
  "roas",
  "atualizado",
];
export const COLUMNS_COOKIE = "prisma_campanhas_colunas";

export const CPL_HELP = "Custo por lead: gasto dividido pelos leads recebidos.";

export function columnHelp(id: ColumnId): string | null {
  return COLUMNS.find((c) => c.id === id)!.help;
}

/** Colunas escolhidas (do cookie), na ordem da tabela; vazio ou inválido usa o padrão. */
export function parseColumns(raw: string | undefined): ColumnId[] {
  const chosen = new Set((raw ?? "").split(".").filter(Boolean));
  const valid = COLUMN_IDS.filter((id) => chosen.has(id));
  return valid.length ? valid : DEFAULT_COLUMNS;
}
