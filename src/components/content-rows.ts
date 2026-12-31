import type { ContentListItem } from "@/server/services/content";
import type { ContentRow } from "./content-table";
import { dateInTimeZone } from "@/lib/ads/dates";
import type { ContentStatus } from "@/lib/content/status";
import { formatDateTime, formatRelative } from "./ui";

/** Depois de aprovada, a peça não está mais atrasada. */
const OPEN: ReadonlySet<ContentStatus> = new Set([
  "draft",
  "generating",
  "in_review",
  "awaiting_approval",
  "rejected",
  "failed",
]);

/** Só o que a tabela de conteúdos precisa (vai para o navegador). */
export function toContentRows(items: ContentListItem[]): ContentRow[] {
  const today = dateInTimeZone(new Date(), "America/Sao_Paulo");
  return items.map((c) => ({
    id: c.id,
    title: c.title,
    clientName: c.clientName,
    format: c.format,
    status: c.status,
    currentVersion: c.currentVersion,
    hasApprovedVersion: c.hasApprovedVersion,
    assigneeName: c.assigneeName,
    dueLabel: c.dueDate ? c.dueDate.split("-").reverse().slice(0, 2).join("/") : null,
    overdue: c.dueDate !== null && OPEN.has(c.status) && c.dueDate < today,
    updatedLabel: formatRelative(c.updatedAt),
    updatedTitle: formatDateTime(c.updatedAt),
  }));
}
