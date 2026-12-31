/**
 * O que o Consultor enxerga sem IA: regras fixas sobre números já guardados.
 * Cada observação diz o que está bom, o que dá para melhorar e o que está
 * ruim, com o número que a sustenta e um próximo passo. Sem banco e sem
 * relógio: a mesma entrada dá sempre a mesma saída.
 */

export const TONES = ["ruim", "melhorar", "bom"] as const;
export type Tone = (typeof TONES)[number];
export const TONE_LABELS: Record<Tone, string> = { ruim: "Ruim", melhorar: "Dá para melhorar", bom: "Bom" };

export const AREAS = ["estrategia", "producao", "criativo", "trafego", "busca", "parcerias", "funil", "marca"] as const;
export type Area = (typeof AREAS)[number];
export const AREA_LABELS: Record<Area, string> = {
  estrategia: "Estratégia",
  producao: "Produção",
  criativo: "Criativo",
  trafego: "Tráfego",
  busca: "Busca no Google",
  parcerias: "Parcerias",
  funil: "Funil",
  marca: "Marca",
};

export interface Finding {
  id: string;
  tone: Tone;
  area: Area;
  title: string;
  /** O número ou fato que sustenta a observação. */
  detail: string;
  /** Próximo passo; vazio quando está bom. */
  action: string;
  href: string;
}

export interface PostFact {
  id: string;
  title: string;
  format: string;
  /** Curtidas, comentários, compartilhamentos e salvamentos. */
  interactions: number;
  reach: number | null;
}

export interface CampaignFact {
  id: string;
  name: string;
  verdict: "boa" | "atencao" | "ruim" | "sem_dados";
  summary: string;
  recommendation: string;
}

/** O que pede atenção nas parcerias do cliente. */
export interface PartnerFacts {
  open: number;
  expired: Array<{ partnerId: string; name: string; endsOn: string; ads: boolean }>;
  expiring: Array<{ partnerId: string; name: string; endsOn: string }>;
  /** Conteúdo fechado ou entregue sem autorização registrada. */
  unauthorized: Array<{ partnerId: string; name: string }>;
  /** Próximo passo com a data vencida. */
  overdue: Array<{ partnerId: string; name: string }>;
}

export interface ClientFacts {
  clientId: string;
  /** AAAA-MM-DD, no fuso da agência. */
  today: string;
  brand: { percent: number; missing: string[] };
  package: number;
  month: { produced: number; approved: number; plan: "none" | "draft" | "approved" };
  waiting: Array<{ id: string; title: string; days: number }>;
  failedPieces: Array<{ id: string; title: string }>;
  publications: { failed: number; scheduled: number; lastPublished: string | null; connected: boolean };
  /** Publicações com números dos últimos 60 dias. */
  posts: PostFact[];
  /** `null`: sem conta de anúncio ligada. */
  campaigns: CampaignFact[] | null;
  /** `null`: sem site ligado, ou antes da primeira leitura. */
  seo: { clicks: number; before: number; opportunities: Array<{ title: string; subject: string }> } | null;
  /** `null`: nenhuma parceria cadastrada. */
  partners: PartnerFacts | null;
  /** `null`: nenhum lead cadastrado. */
  funnel: { open: number; stale: number; leads30d: number; customers30d: number } | null;
}

export const WAITING_DAYS = 3;
export const SILENT_DAYS = 7;
export const STALE_LEAD_DAYS = 3;
const MIN_POSTS = 5;
/** Com menos cliques que isto, a variação é acaso. */
const MIN_CLICKS = 20;
const MAX_NAMED = 3;

const n = (count: number, one: string, many: string) => `${count.toLocaleString("pt-BR")} ${count === 1 ? one : many}`;
const names = (items: Array<{ title: string }>) => {
  const shown = items.slice(0, MAX_NAMED).map((i) => `“${i.title}”`);
  const rest = items.length - shown.length;
  return `${shown.join(", ")}${rest > 0 ? ` e mais ${rest}` : ""}`;
};
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** Do que custa mais caro deixar para depois: direito de imagem, verba no ar, entrega. */
const URGENCY: Area[] = ["parcerias", "trafego", "producao", "funil", "busca", "criativo", "estrategia", "marca"];
export const byUrgency = (a: Finding, b: Finding) => URGENCY.indexOf(a.area) - URGENCY.indexOf(b.area);

const ORDER: Record<Tone, number> = { ruim: 0, melhorar: 1, bom: 2 };

export function assessClient(f: ClientFacts): Finding[] {
  const out: Finding[] = [];
  const add = (x: Finding) => out.push(x);
  const base = `/clientes/${f.clientId}`;
  const [year, month, day] = f.today.split("-").map(Number) as [number, number, number];
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();

  const people = (items: Array<{ name: string }>) => names(items.map((i) => ({ title: i.name })));
  const where = (items: Array<{ partnerId: string }>) =>
    new Set(items.map((i) => i.partnerId)).size === 1
      ? `/parcerias/${items[0]!.partnerId}`
      : `/parcerias?cliente=${f.clientId}`;

  // Parcerias: usar imagem de alguém sem autorização em vigor vem antes de tudo.
  if (f.partners) {
    const p = f.partners;
    if (p.expired.length)
      add({
        id: "rights-expired",
        tone: "ruim",
        area: "parcerias",
        title: `${n(p.expired.length, "autorização de uso vencida", "autorizações de uso vencidas")}`,
        detail: `${people(p.expired)}.${p.expired.some((e) => e.ads) ? " Inclui uso em anúncios." : ""}`,
        action: "Tire o conteúdo do ar ou registre a renovação.",
        href: where(p.expired),
      });
    if (p.unauthorized.length)
      add({
        id: "rights-missing",
        tone: "ruim",
        area: "parcerias",
        title: `${n(p.unauthorized.length, "parceria fechada", "parcerias fechadas")} sem autorização de uso`,
        detail: `${people(p.unauthorized)}.`,
        action: "Peça a autorização por escrito e registre o documento antes de publicar.",
        href: where(p.unauthorized),
      });
    if (p.expiring.length)
      add({
        id: "rights-expiring",
        tone: "melhorar",
        area: "parcerias",
        title: `${n(p.expiring.length, "autorização de uso vence", "autorizações de uso vencem")} em até 30 dias`,
        detail: `${people(p.expiring)}. A primeira vence em ${p.expiring[0]!.endsOn.split("-").reverse().join("/")}.`,
        action: "Combine a renovação ou programe a retirada.",
        href: where(p.expiring),
      });
  }

  // Marca
  if (f.brand.percent < 100)
    add({
      id: "brand",
      tone: f.brand.percent < 50 ? "ruim" : "melhorar",
      area: "marca",
      title: "Perfil da marca incompleto",
      detail: `${f.brand.percent}% preenchido. Falta: ${f.brand.missing.slice(0, 4).join(", ")}${f.brand.missing.length > 4 ? "…" : ""}.`,
      action: "Complete o perfil: é dele que saem o tom e os limites de cada texto.",
      href: `${base}?aba=marca`,
    });

  // Estratégia
  if (f.month.plan !== "approved")
    add({
      id: "plan",
      tone: day > 5 ? "ruim" : "melhorar",
      area: "estrategia",
      title: f.month.plan === "none" ? "Mês sem linha editorial" : "Linha editorial ainda em rascunho",
      detail: `Hoje é dia ${day}${f.month.plan === "none" ? " e nenhuma pauta foi planejada" : " e as pautas não foram aprovadas"}.`,
      action: f.month.plan === "none" ? "Monte as pautas do mês." : "Revise e aprove as pautas.",
      href: `${base}?aba=editorial`,
    });

  // Produção: compara com o que já deveria estar pronto nesta altura do mês.
  if (f.package > 0) {
    const expected = Math.floor((f.package * day) / daysInMonth);
    const missing = expected - f.month.approved;
    if (f.month.approved >= f.package)
      add({
        id: "pace",
        tone: "bom",
        area: "producao",
        title: "Pacote do mês entregue",
        detail: `${f.month.approved} de ${f.package} peças aprovadas.`,
        action: "",
        href: `${base}?aba=conteudos`,
      });
    else if (missing > 0)
      add({
        id: "pace",
        tone: missing >= Math.max(2, f.package * 0.25) ? "ruim" : "melhorar",
        area: "producao",
        title: "Entrega atrás do ritmo",
        detail: `${f.month.approved} de ${f.package} peças aprovadas; no dia ${day}, o ritmo pede ${expected}. Produzidas: ${f.month.produced}.`,
        action:
          f.month.produced - f.month.approved >= missing
            ? "As peças existem: o que falta é revisar e aprovar."
            : "Crie as peças que faltam a partir das pautas.",
        href: f.month.produced - f.month.approved >= missing ? "/aprovacoes" : `${base}?aba=editorial`,
      });
    else if (expected > 0)
      add({
        id: "pace",
        tone: "bom",
        area: "producao",
        title: "Entrega no ritmo",
        detail: `${f.month.approved} de ${f.package} peças aprovadas até o dia ${day}.`,
        action: "",
        href: `${base}?aba=conteudos`,
      });
  } else
    add({
      id: "package",
      tone: "melhorar",
      area: "producao",
      title: "Pacote mensal não informado",
      detail: "Sem a quantidade contratada, não dá para dizer se a entrega está em dia.",
      action: "Informe quantas peças o cliente contratou.",
      href: `${base}?aba=editorial`,
    });

  const late = f.waiting.filter((w) => w.days >= WAITING_DAYS).sort((a, b) => b.days - a.days);
  if (late.length)
    add({
      id: "waiting",
      tone: late[0]!.days >= 2 * WAITING_DAYS ? "ruim" : "melhorar",
      area: "producao",
      title: `${n(late.length, "peça parada", "peças paradas")} esperando aprovação`,
      detail: `${names(late)}. A mais antiga espera há ${late[0]!.days} dias.`,
      action: "Decida ou cobre o cliente pelo link de aprovação.",
      href: "/aprovacoes",
    });
  if (f.failedPieces.length)
    add({
      id: "failed-pieces",
      tone: "ruim",
      area: "producao",
      title: `${n(f.failedPieces.length, "peça falhou", "peças falharam")} na geração`,
      detail: `${names(f.failedPieces)}.`,
      action: "Abra a peça para ver o motivo e gerar de novo.",
      href: f.failedPieces.length === 1 ? `/conteudos/${f.failedPieces[0]!.id}` : "/conteudos?status=failed",
    });
  if (f.publications.failed)
    add({
      id: "failed-posts",
      tone: "ruim",
      area: "producao",
      title: `${n(f.publications.failed, "publicação falhou", "publicações falharam")}`,
      detail: "O post não saiu na rede.",
      action: "Veja o motivo e publique de novo.",
      href: `/publicacoes?cliente=${f.clientId}`,
    });

  // Presença nas redes
  if (f.publications.connected) {
    const silent = f.publications.lastPublished ? daysBetween(f.publications.lastPublished, f.today) : null;
    if ((silent === null || silent >= SILENT_DAYS) && f.publications.scheduled === 0)
      add({
        id: "silent",
        tone: silent === null || silent >= 2 * SILENT_DAYS ? "ruim" : "melhorar",
        area: "estrategia",
        title: silent === null ? "Nada publicado pelo sistema ainda" : `Perfil parado há ${silent} dias`,
        detail: "Também não há publicação agendada.",
        action: "Agende uma peça já aprovada.",
        href: `/publicacoes?cliente=${f.clientId}`,
      });
    else if (f.publications.scheduled > 0)
      add({
        id: "scheduled",
        tone: "bom",
        area: "estrategia",
        title: "Próximos posts garantidos",
        detail: `${n(f.publications.scheduled, "publicação agendada", "publicações agendadas")}.`,
        action: "",
        href: `/publicacoes?cliente=${f.clientId}`,
      });
  }

  // Criativo: cada post contra a mediana do próprio cliente (não contra uma média de mercado).
  const mid = median(f.posts.map((p) => p.interactions));
  if (f.posts.length >= MIN_POSTS && mid !== null && mid > 0) {
    const sorted = [...f.posts].sort((a, b) => b.interactions - a.interactions);
    const best = sorted[0]!;
    const weak = sorted.filter((p) => p.interactions <= mid / 2);
    if (best.interactions >= mid * 1.5)
      add({
        id: "best-post",
        tone: "bom",
        area: "criativo",
        title: `“${best.title}” puxou o resultado`,
        detail: `${n(best.interactions, "interação", "interações")}, ${(best.interactions / mid).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} vezes a mediana dos últimos ${f.posts.length} posts (${mid.toLocaleString("pt-BR")}).`,
        action: "",
        href: `/conteudos/${best.id}`,
      });
    if (weak.length)
      add({
        id: "weak-posts",
        tone: "melhorar",
        area: "criativo",
        title: `${n(weak.length, "post rendeu", "posts renderam")} menos da metade do normal`,
        detail: `${names(weak.reverse())}. Mediana do cliente: ${n(mid, "interação", "interações")}.`,
        action: `Compare com “${best.title}” e teste outro gancho no mesmo tema.`,
        href: `/conteudos/${weak[0]!.id}`,
      });
  }

  // Tráfego: o veredito já vem do motor de campanhas.
  if (f.campaigns) {
    for (const c of f.campaigns.filter((x) => x.verdict === "ruim" || x.verdict === "atencao"))
      add({
        id: `campaign-${c.id}`,
        tone: c.verdict === "ruim" ? "ruim" : "melhorar",
        area: "trafego",
        title: `Anúncios: ${c.name}`,
        detail: c.summary,
        action: c.recommendation,
        href: `/campanhas/${c.id}`,
      });
    const good = f.campaigns.filter((c) => c.verdict === "boa");
    if (good.length)
      add({
        id: "campaigns-good",
        tone: "bom",
        area: "trafego",
        title: `${n(good.length, "campanha vai", "campanhas vão")} bem`,
        detail: `${names(good.map((c) => ({ title: c.name })))}.`,
        action: "",
        href: `/campanhas?cliente=${f.clientId}`,
      });
  }

  // Busca do Google: 28 dias contra os 28 anteriores.
  if (f.seo) {
    const href = `/seo/${f.clientId}`;
    const change = f.seo.before >= MIN_CLICKS ? (f.seo.clicks - f.seo.before) / f.seo.before : null;
    const detail = `${f.seo.clicks.toLocaleString("pt-BR")} cliques em 28 dias, contra ${f.seo.before.toLocaleString("pt-BR")} nos 28 anteriores.`;
    if (change !== null && change <= -0.2)
      add({
        id: "seo-drop",
        tone: change <= -0.4 ? "ruim" : "melhorar",
        area: "busca",
        title: `Cliques da busca caíram ${Math.round(-change * 100)}%`,
        detail,
        action: "Veja em SEO quais páginas e buscas perderam cliques.",
        href,
      });
    else if (change !== null && change >= 0.2)
      add({
        id: "seo-up",
        tone: "bom",
        area: "busca",
        title: `Cliques da busca subiram ${Math.round(change * 100)}%`,
        detail,
        action: "",
        href,
      });
    const first = f.seo.opportunities[0];
    if (first)
      add({
        id: "seo-opportunities",
        tone: "melhorar",
        area: "busca",
        title: `${n(f.seo.opportunities.length, "melhoria", "melhorias")} na busca do Google`,
        detail: `A primeira: ${first.title.toLowerCase()}, em “${first.subject}”.`,
        action: "Abra SEO e comece pelo topo da lista.",
        href,
      });
  }

  const overdue = f.partners?.overdue ?? [];
  if (overdue.length)
    add({
      id: "partners-overdue",
      tone: "melhorar",
      area: "parcerias",
      title: n(overdue.length, "parceria com passo atrasado", "parcerias com passo atrasado"),
      detail: `${people(overdue)}. Em andamento: ${f.partners!.open}.`,
      action: "Faça o contato e marque a nova data.",
      href: where(overdue),
    });

  // Funil
  if (f.funnel) {
    if (f.funnel.stale)
      add({
        id: "stale-leads",
        tone: f.funnel.stale >= 5 || f.funnel.stale >= f.funnel.open / 2 ? "ruim" : "melhorar",
        area: "funil",
        title: `${n(f.funnel.stale, "lead sem andamento", "leads sem andamento")} há ${STALE_LEAD_DAYS} dias ou mais`,
        detail: `De ${n(f.funnel.open, "lead em aberto", "leads em aberto")}.`,
        action: "Fale com os mais recentes primeiro e registre o contato.",
        href: `/leads?cliente=${f.clientId}`,
      });
    if (f.funnel.customers30d)
      add({
        id: "customers",
        tone: "bom",
        area: "funil",
        title: `${n(f.funnel.customers30d, "lead virou cliente", "leads viraram clientes")} em 30 dias`,
        detail: `Entraram ${n(f.funnel.leads30d, "lead", "leads")} no período.`,
        action: "",
        href: `/leads?cliente=${f.clientId}`,
      });
  }

  // Ordenação estável: ruins, melhorias e o que vai bem, na ordem em que as regras aparecem.
  return out.sort((a, b) => ORDER[a.tone] - ORDER[b.tone]);
}

/** Uma frase para abrir a conversa, só com o que as regras encontraram. */
export function openingLine(clientName: string, findings: Finding[]): string {
  const count = (t: Tone) => findings.filter((f) => f.tone === t).length;
  const [bad, improve, good] = [count("ruim"), count("melhorar"), count("bom")];
  if (!bad && !improve)
    return good ? `${clientName} está em dia.` : `Ainda não há dados suficientes de ${clientName} para avaliar.`;
  const first = findings[0]!;
  const parts = [
    bad ? n(bad, "ponto ruim", "pontos ruins") : "",
    improve ? n(improve, "melhoria", "melhorias") : "",
    good ? n(good, "ponto bom", "pontos bons") : "",
  ].filter(Boolean);
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} e ${parts.at(-1)}` : parts[0]!;
  return `${clientName}: ${list}. Comece por: ${first.title}.`;
}
