import { AD_PLATFORMS, PLATFORM_INFO } from "@/lib/ads/platforms";
import crypto from "node:crypto";
import { z } from "zod";
import type { AuthContext } from "../auth/types";
import { NotFoundError, ValidationError } from "../errors";
import { CONTENT_FORMATS, CHANNELS, OBJECTIVES } from "@/lib/content/document";
import { CONTENT_STATUSES, STATUS_LABELS } from "@/lib/content/status";
import { getCostSummary } from "../services/costs";
import { addComment, createContent, getContent, listContents, listPendingApprovals } from "../services/content";
import { MEMORY_KINDS, addMemory, getClient, listClients, listMemories } from "../services/clients";
import { monthByClient, monthCalendar } from "../services/month";
import { currentMonth, getEditorialPlan } from "../services/editorial";
import { listPublications } from "../services/publications";
import { monthlyReport } from "../services/reports";
import { myTasks } from "../services/tasks";
import { clientBestTimes, suggestTimes } from "../services/best-time";
import { CONFIDENCE_LABELS, slotLabel, slotReason, whenLabel } from "@/lib/best-time";
import { PERIODS, listCampaigns } from "../services/ads-campaigns";
import { assessAll, assessOne } from "../services/consultant";
import { funnelSummary } from "../services/leads";
import { RESULT_METRICS, getClientResults } from "../services/results";
import { ACTION_LABELS, VERDICTS, VERDICT_LABELS } from "@/lib/ads/verdict";
import { AUTHORIZATION_LABELS, KIND_LABELS, PARTNER_STAGE_LABELS } from "@/lib/partners";
import { ctrOf, formatPercent, formatPosition, OPPORTUNITY_INFO } from "@/lib/seo/opportunities";
import { listPartners } from "../services/partners";
import { getSeo, listSeo, type SeoSummary } from "../services/seo";
import { AREA_LABELS, TONE_LABELS, type Finding } from "@/lib/consultant/findings";
import { METRICS, formatMetric } from "@/lib/metrics";
import { publicBase } from "../services/integration-apps";
import type { McpScope } from "./oauth";

/**
 * O que um assistente pode fazer no PRISMA OS. Tudo passa pelos mesmos
 * serviços das telas, com o papel e os clientes de quem conectou. Nenhuma
 * ferramenta aprova, publica, apaga ou muda verba: isso é decisão de pessoa,
 * na tela.
 */
export interface AssistantTool<S extends z.ZodObject = z.ZodObject> {
  name: string;
  title: string;
  description: string;
  scope: McpScope;
  input: S;
  run(auth: AuthContext, args: z.output<S>): Promise<unknown>;
}

export const defineTool = <S extends z.ZodObject>(t: AssistantTool<S>): AssistantTool => t as unknown as AssistantTool;

const link = (path: string) => `${publicBase().url ?? ""}${path}`;
const Month = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Use AAAA-MM.")
  .optional()
  .describe("Mês no formato AAAA-MM. Sem valor, o mês atual.");
const ClientRef = z.string().trim().min(1).max(120).describe("Nome ou id do cliente");
const plain = (v: string) => v.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();

/** Aceita o id ou o nome (sem depender de acento ou maiúscula). Um nome ambíguo volta como erro com as opções. */
export async function findClient(auth: AuthContext, ref: string): Promise<{ id: string; name: string }> {
  const all = await listClients(auth, { includeArchived: false });
  const wanted = plain(ref);
  const exact = all.find((c) => c.id === ref || plain(c.name) === wanted);
  if (exact) return { id: exact.id, name: exact.name };
  const near = all.filter((c) => plain(c.name).includes(wanted));
  if (near.length === 1) return { id: near[0]!.id, name: near[0]!.name };
  if (near.length > 1)
    throw new ValidationError(`Mais de um cliente com esse nome: ${near.map((c) => c.name).join(", ")}. Diga qual.`);
  throw new NotFoundError(
    all.length
      ? `Cliente não encontrado. Clientes disponíveis: ${all
          .slice(0, 40)
          .map((c) => c.name)
          .join(", ")}.`
      : "Nenhum cliente cadastrado ou liberado para você.",
  );
}

export const ASSISTANT_TOOLS: AssistantTool[] = [
  defineTool({
    name: "listar_clientes",
    title: "Listar clientes",
    description: "Clientes da agência que a pessoa acessa, com segmento, situação e aprovações pendentes.",
    scope: "ler",
    input: z.object({}),
    run: async (auth) =>
      (await listClients(auth)).map((c) => ({
        id: c.id,
        nome: c.name,
        segmento: c.segment,
        situacao: c.status,
        pecas: c.contentCount,
        aprovacoesPendentes: c.pendingApprovals,
        link: link(`/clientes/${c.id}`),
      })),
  }),
  defineTool({
    name: "ver_cliente",
    title: "Ver cliente",
    description:
      "Perfil da marca (negócio, público, tom de voz, termos proibidos) e o que a equipe anotou sobre o cliente. Consulte antes de escrever qualquer texto para ele.",
    scope: "ler",
    input: z.object({ cliente: ClientRef }),
    run: async (auth, { cliente }) => {
      const { id } = await findClient(auth, cliente);
      const [c, memories] = await Promise.all([getClient(auth, id), listMemories(auth, id)]);
      return {
        id: c.id,
        nome: c.name,
        segmento: c.segment,
        negocio: c.brand.business,
        publico: c.brand.audience,
        voz: c.brand.voice,
        canais: c.brand.channels,
        anotacoes: memories.filter((m) => m.status === "active").map((m) => ({ tipo: m.kind, texto: m.content })),
        link: link(`/clientes/${c.id}`),
      };
    },
  }),
  defineTool({
    name: "situacao_do_mes",
    title: "Situação do mês",
    description:
      "Por cliente: quanto foi contratado, produzido e aprovado no mês, e o que está parado (em revisão, aguardando aprovação, com falha).",
    scope: "ler",
    input: z.object({ mes: Month }),
    run: async (auth, { mes }) => {
      const month = mes ?? currentMonth();
      return {
        mes: month,
        clientes: (await monthByClient(auth, month)).map((c) => ({
          cliente: c.name,
          contratado: c.contracted,
          produzido: c.produced,
          aprovado: c.approvedThisMonth,
          linhaEditorial: { none: "não iniciada", draft: "rascunho", approved: "aprovada" }[c.plan],
          aguardandoAprovacao: c.awaitingApproval,
          emRevisao: c.inReview,
          comFalha: c.failed,
        })),
      };
    },
  }),
  defineTool({
    name: "listar_pecas",
    title: "Listar peças",
    description: "Peças de conteúdo (posts, carrosséis, stories), da mais recente para a mais antiga.",
    scope: "ler",
    input: z.object({
      cliente: ClientRef.optional(),
      status: z
        .enum(CONTENT_STATUSES)
        .optional()
        .describe(
          `Situação: ${Object.entries(STATUS_LABELS)
            .map(([k, v]) => `${k} (${v})`)
            .join(", ")}`,
        ),
      busca: z.string().max(80).optional().describe("Parte do título"),
      limite: z.number().int().min(1).max(50).default(20),
    }),
    run: async (auth, a) => {
      const clientId = a.cliente ? (await findClient(auth, a.cliente)).id : undefined;
      const r = await listContents(auth, { clientId, status: a.status, search: a.busca, limit: a.limite });
      return {
        total: r.total,
        pecas: r.items.map((i) => ({
          id: i.id,
          titulo: i.title,
          cliente: i.clientName,
          formato: i.format,
          canal: i.channel,
          objetivo: i.objective,
          situacao: STATUS_LABELS[i.status],
          atualizada: i.updatedAt,
          link: link(`/conteudos/${i.id}`),
        })),
      };
    },
  }),
  defineTool({
    name: "ver_peca",
    title: "Ver peça",
    description:
      "Texto completo de uma peça (lâminas, legenda, hashtags), revisão de qualidade, comentários e decisões.",
    scope: "ler",
    input: z.object({ id: z.string().uuid().describe("Id da peça, de listar_pecas") }),
    run: async (auth, { id }) => {
      const c = await getContent(auth, id);
      return {
        titulo: c.title,
        cliente: c.clientName,
        situacao: STATUS_LABELS[c.status],
        briefing: c.briefing,
        versao: c.current?.number ?? null,
        documento: c.current?.document ?? null,
        qualidade: c.quality,
        comentarios: c.comments.map((m) => ({ de: m.authorName, texto: m.body, em: m.createdAt })),
        decisoes: c.approvals.map((a) => ({
          versao: a.versionNumber,
          situacao: a.status,
          por: a.decidedByName,
          comentario: a.decisionNote,
        })),
        link: link(`/conteudos/${c.id}`),
      };
    },
  }),
  defineTool({
    name: "aprovacoes_pendentes",
    title: "Aprovações pendentes",
    description: "O que está esperando aprovação, do mais antigo para o mais novo.",
    scope: "ler",
    input: z.object({ cliente: ClientRef.optional() }),
    run: async (auth, { cliente }) => {
      const clientId = cliente ? (await findClient(auth, cliente)).id : undefined;
      return (await listPendingApprovals(auth, clientId)).map((a) => ({
        titulo: a.title,
        cliente: a.clientName,
        versao: a.versionNumber,
        pedidoPor: a.requestedByName,
        pedidoEm: a.requestedAt,
        observacao: a.requestNote,
        link: link(`/conteudos/${a.contentId}`),
      }));
    },
  }),
  defineTool({
    name: "calendario",
    title: "Calendário do mês",
    description: "Pautas do mês e publicações agendadas ou feitas, no dia em que saem, com formato e situação.",
    scope: "ler",
    input: z.object({ mes: Month, cliente: ClientRef.optional() }),
    run: async (auth, { mes, cliente }) => {
      const clientId = cliente ? (await findClient(auth, cliente)).id : undefined;
      return (await monthCalendar(auth, mes ?? currentMonth(), clientId)).map((e) => ({
        data: e.date,
        cliente: e.clientName,
        titulo: e.title,
        formato: e.format,
        situacao: e.contentStatus ? STATUS_LABELS[e.contentStatus] : "Planejada",
        link: e.contentItemId ? link(`/conteudos/${e.contentItemId}`) : null,
      }));
    },
  }),
  defineTool({
    name: "linha_editorial",
    title: "Linha editorial",
    description: "Linha editorial de um cliente no mês: pautas, objetivos, briefing de cada uma e se já foi aprovada.",
    scope: "ler",
    input: z.object({ cliente: ClientRef, mes: Month }),
    run: async (auth, { cliente, mes }) => {
      const { id } = await findClient(auth, cliente);
      return (
        (await getEditorialPlan(auth, id, mes ?? currentMonth())) ?? {
          aviso: "Ainda não há linha editorial para este mês.",
        }
      );
    },
  }),
  defineTool({
    name: "publicacoes",
    title: "Publicações nas redes",
    description: "Publicações agendadas, feitas e com falha, com curtidas, comentários e alcance quando disponíveis.",
    scope: "ler",
    input: z.object({
      cliente: ClientRef.optional(),
      status: z.enum(["scheduled", "publishing", "published", "failed", "cancelled"]).optional(),
      limite: z.number().int().min(1).max(50).default(20),
    }),
    run: async (auth, a) => {
      const clientId = a.cliente ? (await findClient(auth, a.cliente)).id : undefined;
      return listPublications(auth, { clientId, status: a.status, limit: a.limite });
    },
  }),
  defineTool({
    name: "relatorio_do_mes",
    title: "Relatório do mês",
    description: "Entregas, publicações, resultados nas redes e aprovações de um cliente no mês.",
    scope: "ler",
    input: z.object({ cliente: ClientRef, mes: Month }),
    run: async (auth, { cliente, mes }) => {
      const { id } = await findClient(auth, cliente);
      return monthlyReport(auth, id, mes ?? currentMonth());
    },
  }),
  defineTool({
    name: "minhas_tarefas",
    title: "Minhas tarefas",
    description: "Peças sob responsabilidade da pessoa conectada, com prazo.",
    scope: "ler",
    input: z.object({}),
    run: (auth) => myTasks(auth, 50),
  }),
  defineTool({
    name: "custos_de_ia",
    title: "Custos de IA",
    description: "Gasto com IA no mês, por cliente e por tarefa. Só para proprietários e administradores.",
    scope: "ler",
    input: z.object({}),
    run: (auth) => getCostSummary(auth),
  }),
  defineTool({
    name: "criar_rascunho",
    title: "Criar rascunho de peça",
    description:
      "Cria uma peça a partir de um briefing. A peça nasce para revisão: não é aprovada nem publicada. Consulte ver_cliente antes, para respeitar a marca.",
    scope: "escrever",
    input: z.object({
      cliente: ClientRef,
      titulo: z.string().trim().min(2).max(200),
      briefing: z.string().trim().min(10).max(6000).describe("O que a peça precisa dizer, para quem e por quê"),
      formato: z.enum(CONTENT_FORMATS),
      canal: z.enum(CHANNELS).default("instagram"),
      objetivo: z.enum(OBJECTIVES),
      mensagens: z.string().max(3000).default("").describe("Mensagens obrigatórias, uma por linha"),
      chamada: z.string().max(300).default("").describe("Chamada para ação"),
      laminas: z.number().int().min(1).max(10).optional().describe("Só para carrossel (2 a 10)"),
      escreverComIa: z
        .boolean()
        .default(true)
        .describe("true: a IA do PRISMA escreve o texto. false: monta com o texto do briefing"),
    }),
    run: async (auth, a) => {
      const c = await findClient(auth, a.cliente);
      const r = await createContent(auth, {
        clientId: c.id,
        title: a.titulo,
        channel: a.canal,
        format: a.formato,
        objective: a.objetivo,
        briefing: { text: a.briefing, keyMessages: a.mensagens, cta: a.chamada },
        slideCount: a.laminas ?? (a.formato === "carousel" ? 5 : 1),
        mode: a.escreverComIa ? "ai" : "manual",
        requestId: crypto.randomUUID(),
      });
      return {
        id: r.contentId,
        cliente: c.name,
        situacao: a.escreverComIa ? "Sendo escrita. Consulte ver_peca em um minuto." : "Rascunho criado.",
        link: link(`/conteudos/${r.contentId}`),
      };
    },
  }),
  defineTool({
    name: "comentar_peca",
    title: "Comentar peça",
    description: "Deixa um comentário na peça, em nome da pessoa conectada.",
    scope: "escrever",
    input: z.object({ id: z.string().uuid(), comentario: z.string().trim().min(1).max(4000) }),
    run: async (auth, { id, comentario }) => {
      await addComment(auth, id, { body: comentario });
      return { ok: true, link: link(`/conteudos/${id}`) };
    },
  }),
  defineTool({
    name: "anotar_sobre_cliente",
    title: "Anotar sobre o cliente",
    description:
      "Guarda uma informação sobre o cliente para as próximas peças. Use fact só para o que a pessoa confirmou; o resto é hypothesis ou suggestion.",
    scope: "escrever",
    input: z.object({
      cliente: ClientRef,
      tipo: z.enum(MEMORY_KINDS),
      texto: z.string().trim().min(3).max(2000),
    }),
    run: async (auth, a) => {
      const c = await findClient(auth, a.cliente);
      await addMemory(auth, c.id, { kind: a.tipo, content: a.texto });
      return { ok: true, cliente: c.name };
    },
  }),
  defineTool({
    name: "melhor_horario",
    title: "Melhor dia e horário para postar",
    description:
      "Melhores dias e horários do perfil do cliente por rede, calculados pelo histórico dele (ou por um estudo, quando faltam posts), e as próximas datas livres. Horário de Brasília. Não agenda nada.",
    scope: "ler",
    input: z.object({ cliente: ClientRef }),
    run: async (auth, { cliente }) => {
      const { id, name } = await findClient(auth, cliente);
      const times = await clientBestTimes(auth, id);
      return {
        cliente: name,
        redes: await Promise.all(
          times.map(async (t) => ({
            rede: t.networkLabel,
            base: t.confidence === "inicial" ? `estudo mundial da ${t.study.name}` : `${t.sample} posts do perfil`,
            confianca: CONFIDENCE_LABELS[t.confidence],
            horarios: t.slots.map((s) => ({ quando: slotLabel(s), motivo: slotReason(s, t.study) })),
            testar: t.toTest ? slotLabel(t.toTest) : null,
            proximas_datas: (await suggestTimes(auth, { clientId: id, network: t.network })).map((x) =>
              whenLabel(x.at),
            ),
          })),
        ),
      };
    },
  }),
  defineTool({
    name: "consultor",
    title: "O que está bom e ruim",
    description:
      "O que está ruim, o que dá para melhorar e o que vai bem, com o número que sustenta e o próximo passo. Sem cliente, resume todos, do que mais precisa de atenção para o melhor. É calculado por regras: use como ponto de partida para opinar.",
    scope: "ler",
    input: z.object({ cliente: ClientRef.optional() }),
    run: async (auth, { cliente }) => {
      const show = (f: Finding) => ({
        avaliacao: TONE_LABELS[f.tone],
        area: AREA_LABELS[f.area],
        ponto: f.title,
        porque: f.detail,
        proximo_passo: f.action,
        link: link(f.href),
      });
      if (cliente) {
        const { id } = await findClient(auth, cliente);
        const a = await assessOne(auth, id);
        return { cliente: a.clientName, pontos: a.findings.map(show), link: link(`/consultor?cliente=${id}`) };
      }
      return (await assessAll(auth)).map((a) => {
        const first = a.findings.find((f) => f.tone !== "bom");
        return {
          cliente: a.clientName,
          ruim: a.counts.ruim,
          melhorar: a.counts.melhorar,
          bom: a.counts.bom,
          comece_por: first ? show(first) : null,
        };
      });
    },
  }),
  defineTool({
    name: "campanhas",
    title: "Campanhas de anúncios",
    description:
      "Campanhas lidas da Meta, do Google Ads e do TikTok Ads com veredito (boa, atenção, ruim ou sem dados), motivo, gasto, resultados, custo por resultado, CTR e ROAS no período, sem contar hoje. Não pausa nem muda verba.",
    scope: "ler",
    input: z.object({
      cliente: ClientRef.optional(),
      veredito: z.enum(VERDICTS).optional(),
      plataforma: z.enum(AD_PLATFORMS).optional(),
      periodo: z.enum(PERIODS).default("7").describe("7, 14 ou 28 dias, ou mes para o mês atual"),
    }),
    run: async (auth, a) => {
      const clientId = a.cliente ? (await findClient(auth, a.cliente)).id : undefined;
      const rows = await listCampaigns(auth, {
        clientId,
        verdict: a.veredito,
        platform: a.plataforma,
        period: a.periodo,
      });
      return rows.slice(0, 60).map((c) => ({
        campanha: c.name,
        cliente: c.clientName,
        plataforma: PLATFORM_INFO[c.platform].name,
        veredito: VERDICT_LABELS[c.verdict],
        motivo: c.summary,
        recomendacao: c.action ? ACTION_LABELS[c.action] : null,
        recomendacao_situacao: c.diagnosisStatus,
        moeda: c.currency,
        gasto: c.totals.spend,
        resultados: c.totals.results,
        custo_por_resultado: c.totals.cpa,
        meta_custo: c.goal?.targetCostPerResult ?? null,
        ctr_pct: c.totals.ctr,
        roas: c.totals.roas,
        verba_diaria: c.dailyBudget,
        demonstracao: c.isDemo,
        lida_em: c.lastSyncedAt,
        link: link(`/campanhas/${c.id}`),
      }));
    },
  }),
  defineTool({
    name: "busca_google",
    title: "SEO: busca do Google",
    description:
      "Cliques, aparições, CTR e posição do site do cliente na busca do Google (28 dias contra os 28 anteriores), aparições nas respostas por IA, principais buscas e o que melhorar. Sem cliente, resume todos os sites.",
    scope: "ler",
    input: z.object({ cliente: ClientRef.optional() }),
    run: async (auth, a) => {
      const sum = (s: SeoSummary) => ({
        cliente: s.clientName,
        site: s.site.name,
        periodo: s.window ? { de: s.window.since, ate: s.window.until } : null,
        cliques: s.now.clicks,
        cliques_antes: s.before.clicks,
        aparicoes: s.now.impressions,
        ctr: formatPercent(ctrOf(s.now)),
        posicao: formatPosition(s.now.position),
        aparicoes_nas_respostas_por_ia: s.ai?.now.impressions ?? null,
        demonstracao: s.site.isDemo,
        link: link(`/seo/${s.site.clientId}`),
      });
      if (!a.cliente) return (await listSeo(auth)).map(sum);
      const { id, name } = await findClient(auth, a.cliente);
      const d = await getSeo(auth, id);
      if (!d) return { cliente: name, situacao: "Sem site ligado. Ligue em SEO.", link: link("/seo") };
      return {
        ...sum(d),
        melhorar: d.opportunities.map((o) => ({
          tipo: OPPORTUNITY_INFO[o.kind].title,
          onde: o.subject,
          pagina: o.page,
          porque: o.reason,
          o_que_fazer: OPPORTUNITY_INFO[o.kind].action,
        })),
        buscas: d.queries.slice(0, 20).map((q) => ({
          busca: q.value,
          cliques: q.clicks,
          aparicoes: q.impressions,
          posicao: formatPosition(q.position),
        })),
      };
    },
  }),
  defineTool({
    name: "parcerias",
    title: "Parcerias e autorizações de uso",
    description:
      "Criadores UGC, influenciadores e imprensa, com etapa, próximo passo e a situação da autorização de uso. Confira antes de sugerir usar o conteúdo de alguém. E-mail e telefone nunca saem por aqui.",
    scope: "ler",
    input: z.object({ cliente: ClientRef.optional() }),
    run: async (auth, a) => {
      const clientId = a.cliente ? (await findClient(auth, a.cliente)).id : undefined;
      return (await listPartners(auth, { clientId })).items.map((p) => ({
        nome: p.name,
        perfil_ou_veiculo: p.handle,
        tipo: KIND_LABELS[p.kind],
        cliente: p.clientName,
        etapa: PARTNER_STAGE_LABELS[p.stage],
        proximo_passo: p.nextStep || null,
        proximo_passo_em: p.nextStepOn,
        atrasado: p.overdue,
        autorizacao: p.authorization
          ? { situacao: AUTHORIZATION_LABELS[p.authorization.state], ate: p.authorization.endsOn }
          : null,
        entregas: p.deliveries,
        link: link(`/parcerias/${p.id}`),
      }));
    },
  }),
  defineTool({
    name: "funil",
    title: "Funil de vendas",
    description:
      "Contagem de leads por etapa, conversão entre etapas e tempo médio em cada uma. Só números: nome, telefone e e-mail de leads nunca saem por aqui.",
    scope: "ler",
    input: z.object({
      cliente: ClientRef.optional(),
      dias: z.number().int().min(1).max(365).default(90).describe("Leads recebidos nos últimos N dias"),
    }),
    run: async (auth, a) => {
      const clientId = a.cliente ? (await findClient(auth, a.cliente)).id : undefined;
      const f = await funnelSummary(auth, { clientId, days: a.dias });
      const rate = (m: { value: number | null; reason: string | null }) => m.value ?? m.reason;
      return {
        dias: a.dias,
        leads: f.leads,
        leads_de_anuncio: f.paidLeads,
        mql: f.mqls,
        sql: f.sqls,
        clientes: f.customers,
        perdidos: f.lost,
        conversao_lead_mql: rate(f.toMql),
        conversao_mql_sql: rate(f.toSql),
        conversao_sql_cliente: rate(f.toCustomer),
        conversao_total: rate(f.overall),
        dias_ate_cliente: f.daysToCustomer,
      };
    },
  }),
  defineTool({
    name: "resultados",
    title: "Resultados por mês",
    description:
      "ROI, ROAS, CAC, CPL, LTV, churn, MRR, NPS e as outras métricas do cliente, mês a mês, com a fórmula. Métrica sem valor traz o motivo: diga o que falta em vez de estimar.",
    scope: "ler",
    input: z.object({ cliente: ClientRef, meses: z.number().int().min(1).max(12).default(3) }),
    run: async (auth, a) => {
      const { id, name } = await findClient(auth, a.cliente);
      const r = await getClientResults(auth, id, { months: a.meses });
      return {
        cliente: name,
        formulas: Object.fromEntries(RESULT_METRICS.map((m) => [METRICS[m].sigla, METRICS[m].formula])),
        meses: r.months.map((m) => ({
          mes: m.month,
          investimento: m.adSpend
            ? { valor: m.adSpend.amount, origem: m.adSpend.source === "synced" ? "lido das plataformas" : "digitado" }
            : null,
          metricas: Object.fromEntries(
            RESULT_METRICS.map((k) => {
              const x = m.metrics[k];
              return [METRICS[k].sigla, x.value === null ? { sem_valor: x.reason } : formatMetric(k, x.value)];
            }),
          ),
        })),
        link: link(`/clientes/${id}?aba=resultados`),
      };
    },
  }),
];
