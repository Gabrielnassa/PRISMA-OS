import { METRICS, type MetricId } from "./metrics";

/**
 * Glossário de marketing: os termos usados pela agência, agrupados como na
 * lista dos sócios. Os que são métricas usam a definição de src/lib/metrics,
 * para a tela, a dica e o cálculo dizerem sempre a mesma coisa.
 */
export const GLOSSARY_GROUPS = ["Anúncios", "Funil e conversão", "Receita e clientes", "Canais e ferramentas"] as const;
export type GlossaryGroup = (typeof GLOSSARY_GROUPS)[number];

export interface GlossaryTerm {
  id: string;
  sigla: string;
  name: string;
  definition: string;
  formula?: string;
  /** Onde o termo aparece no sistema. */
  where?: { label: string; href: string };
  group: GlossaryGroup;
}

const RESULTS = { label: "Resultados", href: "/resultados" };
const LEADS = { label: "Leads", href: "/leads" };
const PAGES = { label: "Páginas de destino", href: "/leads/paginas" };

const metric = (id: MetricId, group: GlossaryGroup, where?: GlossaryTerm["where"], extra = ""): GlossaryTerm => {
  const m = METRICS[id];
  return { id, sigla: m.sigla, name: m.name, definition: m.explanation + extra, formula: m.formula, group, where };
};

const TERMS = [
  metric("cpa", "Anúncios"),
  metric("cpc", "Anúncios"),
  metric("cpm", "Anúncios"),
  metric("cpl", "Anúncios", RESULTS),
  metric("ctr", "Anúncios"),
  metric("roas", "Anúncios", RESULTS),
  metric("roi", "Anúncios", RESULTS),
  {
    id: "lead",
    sigla: "Lead",
    name: "Contato interessado",
    definition: "Pessoa que deixou um contato e mostrou interesse no que a empresa vende.",
    group: "Funil e conversão",
    where: LEADS,
  },
  {
    id: "mql",
    sigla: "MQL",
    name: "Lead qualificado pelo marketing",
    definition: "Lead com perfil e interesse compatíveis com o que a empresa vende. Ainda não falou com vendas.",
    group: "Funil e conversão",
    where: LEADS,
  },
  {
    id: "sql",
    sigla: "SQL",
    name: "Lead qualificado para vendas",
    definition: "Lead que a equipe de vendas conferiu e aceitou: tem necessidade, condição de comprar e pediu contato.",
    group: "Funil e conversão",
    where: LEADS,
  },
  {
    id: "lp",
    sigla: "LP",
    name: "Página de destino (landing page)",
    definition: "Página feita para uma única ação, como pedir orçamento. É para onde o anúncio leva.",
    group: "Funil e conversão",
    where: PAGES,
  },
  {
    id: "cta",
    sigla: "CTA",
    name: "Chamada para ação",
    definition:
      "Texto que diz o que fazer agora: “Peça um orçamento”, “Agende sua visita”. Costuma ser o botão da página.",
    group: "Funil e conversão",
    where: PAGES,
  },
  {
    id: "cro",
    sigla: "CRO",
    name: "Otimização da taxa de conversão",
    definition:
      "Testar mudanças na página, uma de cada vez, para mais visitas virarem lead sem gastar mais em anúncio.",
    group: "Funil e conversão",
    where: PAGES,
  },
  metric("conv_pagina", "Funil e conversão", PAGES),
  {
    id: "utm",
    sigla: "UTM",
    name: "Marcação de origem no link",
    definition: "Parâmetros no fim do link que dizem de onde a visita veio: canal, tipo de mídia e campanha.",
    group: "Funil e conversão",
    where: PAGES,
  },
  metric("cac", "Receita e clientes", RESULTS),
  metric("ltv", "Receita e clientes", RESULTS),
  metric(
    "ltv_cac",
    "Receita e clientes",
    RESULTS,
    " Regra prática: abaixo de 1 perde dinheiro, de 1 a 3 é apertado, 3 ou mais é saudável.",
  ),
  metric("mrr", "Receita e clientes", RESULTS),
  metric("arr", "Receita e clientes", RESULTS),
  metric("arpa", "Receita e clientes"),
  metric("nps", "Receita e clientes", { label: "Pesquisas de NPS", href: "/resultados/nps" }),
  metric("churn", "Receita e clientes", RESULTS),
  {
    id: "margem_bruta",
    sigla: "Margem bruta",
    name: "Margem bruta",
    definition: "Parte da receita que sobra depois de pagar o custo do produto ou do serviço vendido.",
    formula: "(receita − custo do que foi vendido) ÷ receita",
    group: "Receita e clientes",
    where: RESULTS,
  },
  {
    id: "seo",
    sigla: "SEO",
    name: "Otimização para buscadores",
    definition:
      "Trabalho no site e no conteúdo para aparecer no resultado gratuito do Google. Demora mais e dura mais.",
    group: "Canais e ferramentas",
    where: LEADS,
  },
  {
    id: "sem",
    sigla: "SEM",
    name: "Marketing de busca",
    definition:
      "Presença nos buscadores por meio de anúncios pagos, como os do Google. O efeito para quando a verba para.",
    group: "Canais e ferramentas",
    where: LEADS,
  },
  {
    id: "crm",
    sigla: "CRM",
    name: "Gestão do relacionamento com o cliente",
    definition:
      "Registro de cada contato, da etapa em que está e do que já foi conversado. No PRISMA, é a tela de Leads.",
    group: "Canais e ferramentas",
    where: LEADS,
  },
  {
    id: "cdp",
    sigla: "CDP",
    name: "Plataforma de dados do cliente",
    definition: "Sistema que junta, numa ficha só, o que cada pessoa fez no site, na loja, no e-mail e no atendimento.",
    group: "Canais e ferramentas",
  },
  {
    id: "ugc",
    sigla: "UGC",
    name: "Conteúdo gerado pelo usuário",
    definition: "Fotos, vídeos e relatos feitos por clientes. Só use em anúncio ou post com autorização por escrito.",
    group: "Canais e ferramentas",
    where: LEADS,
  },
  {
    id: "pr",
    sigla: "PR",
    name: "Relações públicas e imprensa",
    definition:
      "Presença conquistada em jornais, podcasts e com influenciadores, por pauta e relacionamento, sem comprar espaço.",
    group: "Canais e ferramentas",
    where: LEADS,
  },
] as const satisfies readonly GlossaryTerm[];

export const GLOSSARY: readonly GlossaryTerm[] = TERMS;

const BY_ID = new Map<string, GlossaryTerm>(GLOSSARY.map((t) => [t.id, t]));
export const glossaryTerm = (id: string): GlossaryTerm | undefined => BY_ID.get(id);

const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Busca sem acento nem maiúscula, na sigla, no nome e na definição. */
export function searchGlossary(query: string): GlossaryTerm[] {
  const q = norm(query.trim());
  if (!q) return [...GLOSSARY];
  return GLOSSARY.filter((t) => norm(`${t.sigla} ${t.name} ${t.definition}`).includes(q));
}
