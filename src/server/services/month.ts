import { monthStart, monthStop } from "./month-sql";
import { AGENCY_TIME_ZONE } from "@/lib/schedule-time";
import type { Step } from "@/lib/steps";
import { z } from "zod";
import { many, one, userCtx, withTx } from "../db";
import type { AuthContext } from "../auth/types";
import type { ContentStatus } from "@/lib/content/status";
import type { EditorialFormat } from "@/lib/content/editorial";
import { providerStatus } from "../ai/gateway";
import { requireClient } from "./clients";

/**
 * Visão do mês da agência: pacote × produzido por cliente, o que está parado
 * esperando alguém (pendências), o calendário de pautas e a lista de
 * configuração de cada cliente. Tudo calculado dos registros do banco; o RLS
 * limita aos clientes a que a pessoa tem acesso.
 */

const MonthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

export interface ClientMonth {
  clientId: string;
  name: string;
  contracted: number;
  produced: number;
  plan: "none" | "draft" | "approved";
  awaitingApproval: number;
  inReview: number;
  generating: number;
  failed: number;
  approvedThisMonth: number;
}

/** Um registro por cliente ativo (ou pausado): pacote, produção e pendências do mês. */
export async function monthByClient(auth: AuthContext, month: string): Promise<ClientMonth[]> {
  const m = MonthSchema.parse(month);
  return withTx(userCtx(auth.userId), async (tx) => {
    const rows = await many<{
      id: string;
      name: string;
      contracted: number;
      produced: number;
      videos_done: number;
      plan: string | null;
      awaiting: number;
      in_review: number;
      generating: number;
      failed: number;
      approved: number;
    }>(
      tx,
      `WITH mm AS (SELECT $2::date AS month, ${monthStart("$2")} AS start, ${monthStop("$2")} AS stop)
       SELECT c.id, c.name,
              coalesce(p.posts + p.carousels + p.stories + p.videos, 0) AS contracted,
              (SELECT count(*)::int FROM content_items ci, mm WHERE ci.client_id = c.id AND ci.status <> 'archived' AND ci.created_at >= mm.start AND ci.created_at < mm.stop) AS produced,
              (SELECT count(*)::int FROM editorial_items i JOIN editorial_plans pl ON pl.id = i.plan_id, mm
                 WHERE i.client_id = c.id AND i.format = 'video' AND i.status = 'done' AND pl.month = mm.month) AS videos_done,
              (SELECT pl.status FROM editorial_plans pl, mm WHERE pl.client_id = c.id AND pl.month = mm.month) AS plan,
              (SELECT count(*)::int FROM approvals a WHERE a.client_id = c.id AND a.status = 'pending') AS awaiting,
              (SELECT count(*)::int FROM content_items ci WHERE ci.client_id = c.id AND ci.status IN ('in_review', 'draft', 'rejected')) AS in_review,
              (SELECT count(*)::int FROM content_items ci WHERE ci.client_id = c.id AND ci.status = 'generating') AS generating,
              (SELECT count(*)::int FROM content_items ci WHERE ci.client_id = c.id AND ci.status = 'failed') AS failed,
              (SELECT count(*)::int FROM approvals a, mm WHERE a.client_id = c.id AND a.status = 'approved' AND a.decided_at >= mm.start AND a.decided_at < mm.stop) AS approved
       FROM clients c LEFT JOIN client_packages p ON p.client_id = c.id
       WHERE c.organization_id = $1 AND c.status <> 'archived'
       ORDER BY lower(c.name)`,
      [auth.organizationId, `${m}-01`],
    );
    return rows.map((r) => ({
      clientId: r.id,
      name: r.name,
      contracted: r.contracted,
      produced: r.produced + r.videos_done,
      plan: (r.plan ?? "none") as ClientMonth["plan"],
      awaitingApproval: r.awaiting,
      inReview: r.in_review,
      generating: r.generating,
      failed: r.failed,
      approvedThisMonth: r.approved,
    }));
  });
}

export interface CalendarEntry {
  date: string; // AAAA-MM-DD
  clientId: string;
  clientName: string;
  title: string;
  format: EditorialFormat;
  /** Situação da pauta e, se já virou peça, da peça. */
  itemStatus: "planned" | "in_production" | "done" | "skipped";
  contentItemId: string | null;
  contentStatus: ContentStatus | null;
  planApproved: boolean;
  /** O que muda de dia ao arrastar; vazio no que já saiu ou tem horário em outro lugar. */
  move: { kind: "pauta"; id: string } | { kind: "publicacao"; ids: string[] } | null;
}

/** Publicações agendadas ou feitas no mês, no dia em que saem (ou saíram). */
async function publicationEntries(auth: AuthContext, month: string, clientId?: string): Promise<CalendarEntry[]> {
  const m = MonthSchema.parse(month);
  const rows = await withTx(userCtx(auth.userId), (tx) =>
    many<{
      day: string;
      client_id: string;
      client_name: string;
      title: string;
      kind: string;
      content_item_id: string | null;
      published: boolean;
      movable: string[] | null;
    }>(
      tx,
      `SELECT to_char(coalesce(p.published_at, p.scheduled_at) AT TIME ZONE $4, 'YYYY-MM-DD') AS day, p.client_id, c.name AS client_name,
              coalesce(ci.title, min(p.title)) AS title, min(p.kind) AS kind, p.content_item_id, bool_or(p.status = 'published') AS published,
              CASE WHEN bool_and(p.status = 'scheduled') THEN array_agg(p.id::text) END AS movable
       FROM publications p JOIN clients c ON c.id = p.client_id AND c.status <> 'archived' LEFT JOIN content_items ci ON ci.id = p.content_item_id
       WHERE p.organization_id = $1 AND p.status IN ('scheduled', 'publishing', 'published') AND ($3::uuid IS NULL OR p.client_id = $3)
         AND coalesce(p.published_at, p.scheduled_at) >= $2::date::timestamp AT TIME ZONE $4
         AND coalesce(p.published_at, p.scheduled_at) < ($2::date + interval '1 month') AT TIME ZONE $4
       GROUP BY day, p.client_id, c.name, ci.title, p.content_item_id, p.media_asset_id
       ORDER BY day, coalesce(p.content_item_id, p.media_asset_id)`,
      [auth.organizationId, `${m}-01`, clientId ?? null, AGENCY_TIME_ZONE],
    ),
  );
  return rows.map((r) => ({
    date: r.day,
    clientId: r.client_id,
    clientName: r.client_name,
    title: r.title,
    format: r.kind === "carousel" || r.kind === "story" || r.kind === "video" ? r.kind : "post",
    itemStatus: r.published ? "done" : "in_production",
    contentItemId: r.content_item_id,
    contentStatus: r.published ? "published" : "scheduled",
    planApproved: true,
    move: r.movable ? { kind: "publicacao", ids: r.movable } : null,
  }));
}

/** Pautas das linhas editoriais do mês (todas as datas), de todos os clientes ou de um. */
async function plannedEntries(
  auth: AuthContext,
  month: string,
  clientId?: string,
): Promise<Array<CalendarEntry & { onQueue: boolean }>> {
  const m = MonthSchema.parse(month);
  return withTx(userCtx(auth.userId), async (tx) => {
    const rows = await many<{
      id: string;
      on_queue: boolean;
      planned_date: Date;
      client_id: string;
      client_name: string;
      title: string;
      format: EditorialFormat;
      status: CalendarEntry["itemStatus"];
      content_item_id: string | null;
      content_status: ContentStatus | null;
      plan_status: string;
    }>(
      tx,
      `SELECT i.id, i.planned_date, i.client_id,
              EXISTS (SELECT 1 FROM publications p WHERE p.content_item_id = i.content_item_id AND p.status IN ('scheduled', 'publishing', 'published')) AS on_queue,
               c.name AS client_name, i.title, i.format, i.status, i.content_item_id, ci.status AS content_status, pl.status AS plan_status
       FROM editorial_items i
       JOIN editorial_plans pl ON pl.id = i.plan_id
       JOIN clients c ON c.id = i.client_id
       LEFT JOIN content_items ci ON ci.id = i.content_item_id
       WHERE i.organization_id = $1 AND pl.month = $2::date AND i.planned_date IS NOT NULL AND i.status <> 'skipped'
         AND ($3::uuid IS NULL OR i.client_id = $3) AND c.status <> 'archived'
       ORDER BY i.planned_date, lower(c.name), i.position`,
      [auth.organizationId, `${m}-01`, clientId ?? null],
    );
    return rows.map((r) => ({
      date: r.planned_date.toISOString().slice(0, 10),
      clientId: r.client_id,
      clientName: r.client_name,
      title: r.title,
      format: r.format,
      itemStatus: r.status,
      contentItemId: r.content_item_id,
      contentStatus: r.content_status,
      planApproved: r.plan_status === "approved",
      onQueue: r.on_queue,
      move: r.status === "done" || r.on_queue ? null : { kind: "pauta", id: r.id },
    }));
  });
}

/**
 * O mês como ele acontece: a pauta fica no dia planejado até a peça ser agendada
 * ou publicada; daí em diante vale o dia da publicação, que pode cair em outro mês.
 */
export async function monthCalendar(auth: AuthContext, month: string, clientId?: string): Promise<CalendarEntry[]> {
  const [planned, publications] = await Promise.all([
    plannedEntries(auth, month, clientId),
    publicationEntries(auth, month, clientId),
  ]);
  return [...planned.filter((e) => !e.onQueue), ...publications].sort((a, b) => a.date.localeCompare(b.date));
}

/** O que falta para o cliente começar a produzir sem atrito (exibido até tudo estar pronto). */
export async function clientChecklist(
  auth: AuthContext,
  clientId: string,
  month: string,
  brandPercent: number,
): Promise<Step[]> {
  const m = MonthSchema.parse(month);
  const r = await withTx(userCtx(auth.userId), async (tx) => {
    await requireClient(tx, auth, clientId);
    return one<{ logo: boolean; photos: number; pkg: number; plan: string | null }>(
      tx,
      `SELECT (SELECT coalesce(visual->>'logoAssetId', '') <> '' FROM brand_profiles WHERE client_id = $1) IS TRUE AS logo,
              (SELECT count(*)::int FROM media_assets WHERE client_id = $1 AND deleted_at IS NULL AND kind = 'image') AS photos,
              coalesce((SELECT posts + carousels + stories + videos FROM client_packages WHERE client_id = $1), 0) AS pkg,
              (SELECT status FROM editorial_plans WHERE client_id = $1 AND month = $2::date) AS plan`,
      [clientId, `${m}-01`],
    );
  });
  const ai = await providerStatus(auth.organizationId);
  const base = `/clientes/${clientId}`;
  return [
    {
      id: "brand",
      label: "Perfil da marca",
      done: brandPercent === 100,
      hint: brandPercent === 100 ? "Completo" : `${brandPercent}% preenchido`,
      href: `${base}?aba=marca`,
    },
    {
      id: "logo",
      label: "Logotipo",
      done: r.logo,
      hint: r.logo ? "Definido no perfil" : "Envie em Arquivos e escolha no perfil",
      href: r.logo ? `${base}?aba=marca` : `${base}?aba=arquivos`,
    },
    {
      id: "photos",
      label: "Fotos do cliente",
      done: r.photos >= 3,
      hint: r.photos >= 3 ? `${r.photos} na biblioteca` : `${r.photos} de pelo menos 3 (envie ou importe do Drive)`,
      href: `${base}?aba=arquivos`,
    },
    {
      id: "package",
      label: "Pacote mensal",
      done: r.pkg > 0,
      hint: r.pkg > 0 ? `${r.pkg} peças por mês` : "Quantas peças o cliente contratou",
      href: `${base}?aba=editorial`,
    },
    {
      id: "editorial",
      label: "Linha editorial do mês",
      done: r.plan === "approved",
      hint:
        r.plan === "approved" ? "Aprovada" : r.plan === "draft" ? "Em rascunho: revise e aprove" : "Ainda não montada",
      href: `${base}?aba=editorial`,
    },
    {
      id: "ai",
      label: "IA conectada",
      done: ai.configured && !ai.isDemo,
      hint: ai.configured ? (ai.isDemo ? "Modo de demonstração" : "Pronta") : "Conecte a chave em Integrações",
      href: "/integracoes",
    },
  ];
}

/** Peças com versão aprovada no mês (aprovação decidida no mês), para a entrega em lote. */
export async function approvedInMonth(
  auth: AuthContext,
  clientId: string,
  month: string,
): Promise<
  Array<{ id: string; title: string; approvedVersionId: string; decidedAt: string; plannedDate: string | null }>
> {
  const m = MonthSchema.parse(month);
  return withTx(userCtx(auth.userId), async (tx) => {
    await requireClient(tx, auth, clientId);
    const rows = await many<{
      id: string;
      title: string;
      approved_version_id: string;
      decided_at: Date;
      planned_date: Date | null;
    }>(
      tx,
      `SELECT ci.id, ci.title, ci.approved_version_id, max(a.decided_at) AS decided_at,
              (SELECT i.planned_date FROM editorial_items i WHERE i.content_item_id = ci.id LIMIT 1) AS planned_date
       FROM content_items ci JOIN approvals a ON a.content_item_id = ci.id AND a.status = 'approved' AND a.content_version_id = ci.approved_version_id
       WHERE ci.client_id = $1 AND ci.approved_version_id IS NOT NULL AND ci.status <> 'archived'
         AND a.decided_at >= ${monthStart("$2")} AND a.decided_at < ${monthStop("$2")}
       GROUP BY ci.id
       ORDER BY coalesce((SELECT i.planned_date FROM editorial_items i WHERE i.content_item_id = ci.id LIMIT 1), (max(a.decided_at) AT TIME ZONE '${AGENCY_TIME_ZONE}')::date), ci.title`,
      [clientId, `${m}-01`],
    );
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      approvedVersionId: r.approved_version_id,
      decidedAt: r.decided_at.toISOString(),
      plannedDate: r.planned_date ? r.planned_date.toISOString().slice(0, 10) : null,
    }));
  });
}
