import Link from "next/link";
import type { Metadata } from "next";
import { requireAuth } from "@/server/auth/next";
import { listClients } from "@/server/services/clients";
import { calendarEntries, looseCalendarEntries, type CalendarEntry } from "@/server/services/month";
import { currentMonth, shiftMonth } from "@/server/services/editorial";
import { EDITORIAL_FORMAT_LABELS, monthLabel } from "@/lib/content/editorial";
import { STATUS_LABELS } from "@/lib/content/status";
import { calendarFeedStatus } from "@/server/services/calendar-feed";
import { can } from "@/server/authz/permissions";
import { DropDay, MovableEntry } from "./move";
import { FeedPanel } from "./feed-panel";
import { Card, EmptyState, LinkButton, PageHeader, Select, cx } from "@/components/ui";
import { FilterForm } from "@/components/filter-form";

export const metadata: Metadata = { title: "Calendário" };

const WEEKDAYS = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"];

/** Cor do ponto: pauta planejada, em produção (pela situação da peça), feita. */
function tone(e: CalendarEntry): string {
  if (e.itemStatus === "done" || e.contentStatus === "approved" || e.contentStatus === "published") return "bg-ok";
  if (e.contentStatus === "awaiting_approval") return "bg-warn";
  if (e.contentStatus === "failed" || e.contentStatus === "rejected") return "bg-danger";
  if (e.contentItemId) return "bg-accent";
  return e.planApproved ? "bg-muted" : "bg-control";
}

function statusText(e: CalendarEntry): string {
  if (e.contentStatus) return STATUS_LABELS[e.contentStatus];
  if (e.itemStatus === "done") return "Feito";
  return e.planApproved ? "Planejada" : "Em rascunho";
}

function Entry({ e, showClient, movable }: { e: CalendarEntry; showClient: boolean; movable: boolean }) {
  const href = e.contentItemId
    ? `/conteudos/${e.contentItemId}`
    : e.contentStatus
      ? "/publicacoes"
      : `/clientes/${e.clientId}?aba=editorial&mes=${e.date.slice(0, 7)}`;
  const link = (
    <Link
      href={href}
      draggable={false}
      title={`${e.clientName} · ${EDITORIAL_FORMAT_LABELS[e.format]} · ${statusText(e)}`}
      className="group flex items-start gap-1.5 rounded-md px-1.5 py-1 hover:bg-surface-2"
    >
      <span aria-hidden className={cx("mt-[6px] size-1.5 shrink-0 rounded-full", tone(e))} />
      <span className="min-w-0 text-sm leading-snug">
        {showClient ? <span className="block truncate text-muted">{e.clientName}</span> : null}
        <span className="block truncate text-fg group-hover:underline">
          {e.format === "video" ? "▶ " : ""}
          {e.title}
        </span>
      </span>
    </Link>
  );
  if (!movable || !e.move) return link;
  const month = e.date.slice(0, 7);
  const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
  const pauta = e.move.kind === "pauta";
  return (
    <MovableEntry
      key={e.date}
      move={{ kind: e.move.kind, ids: e.move.kind === "pauta" ? e.move.id : e.move.ids.join(), from: e.date }}
      title={e.title}
      min={pauta ? `${month}-01` : undefined}
      max={pauta ? `${month}-${last}` : undefined}
    >
      {link}
    </MovableEntry>
  );
}

export default async function CalendarPage({
  searchParams,
}: {
  searchParams: Promise<{ mes?: string; cliente?: string }>;
}) {
  const auth = await requireAuth();
  const sp = await searchParams;
  const month = sp.mes && /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.mes) ? sp.mes : currentMonth();
  const clients = await listClients(auth);
  const clientId = clients.some((c) => c.id === sp.cliente) ? sp.cliente : undefined;
  const [planned, loose] = await Promise.all([
    calendarEntries(auth, month, clientId),
    looseCalendarEntries(auth, month, clientId),
  ]);
  const entries = [...planned, ...loose].sort((a, b) => a.date.localeCompare(b.date));
  const mayMove = { pauta: can(auth.role, "content.create"), publicacao: can(auth.role, "social.publish") };
  const movable = (e: CalendarEntry) => Boolean(e.move && mayMove[e.move.kind]);
  const byDay = new Map<string, CalendarEntry[]>();
  for (const e of entries) byDay.set(e.date, [...(byDay.get(e.date) ?? []), e]);

  const [y, m] = month.split("-").map(Number) as [number, number];
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const lead = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7; // segunda = 0
  const cells: Array<string | null> = [
    ...Array.from({ length: lead }, () => null),
    ...Array.from({ length: days }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`),
  ];
  while (cells.length % 7) cells.push(null);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
  const href = (mm: string) => `/calendario?mes=${mm}${clientId ? `&cliente=${clientId}` : ""}`;

  return (
    <>
      <PageHeader
        title="Calendário"
        actions={
          <span className="flex items-center gap-1">
            <LinkButton href={href(shiftMonth(month, -1))} variant="ghost" size="sm" aria-label="Mês anterior">
              ←
            </LinkButton>
            <span className="min-w-[150px] text-center text-base font-medium text-fg">{monthLabel(month)}</span>
            <LinkButton href={href(shiftMonth(month, 1))} variant="ghost" size="sm" aria-label="Próximo mês">
              →
            </LinkButton>
          </span>
        }
      />
      <FilterForm className="mb-6 flex flex-wrap gap-2" action="/calendario">
        <input type="hidden" name="mes" value={month} />
        <Select name="cliente" defaultValue={clientId ?? ""} aria-label="Cliente" className="max-w-xs">
          <option value="">Todos os clientes</option>
          {clients.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
        <span className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted">
          <span className="flex items-center gap-1.5">
            <span className="size-1.5 rounded-full bg-muted" />
            Planejada
          </span>
          <span className="flex items-center gap-1.5">
            <span className="size-1.5 rounded-full bg-accent" />
            Em produção
          </span>
          <span className="flex items-center gap-1.5">
            <span className="size-1.5 rounded-full bg-warn" />
            Aguardando aprovação
          </span>
          <span className="flex items-center gap-1.5">
            <span className="size-1.5 rounded-full bg-ok" />
            Aprovada ou feita
          </span>
          <span className="flex items-center gap-1.5">
            <span className="size-1.5 rounded-full bg-danger" />
            Reprovada ou com falha
          </span>
        </span>
      </FilterForm>

      {entries.length === 0 ? (
        <EmptyState
          title={`Nada planejado em ${monthLabel(month).toLowerCase()}`}
          description="Aparecem aqui as pautas da linha editorial e as publicações agendadas."
          action={
            clients[0] ? (
              <LinkButton href={`/clientes/${clientId ?? clients[0].id}?aba=editorial&mes=${month}`}>
                Abrir linha editorial
              </LinkButton>
            ) : undefined
          }
        />
      ) : (
        <>
          {/* Desktop: grade do mês. */}
          <Card className="hidden overflow-hidden md:block">
            <div className="grid grid-cols-7 border-b border-line text-sm font-medium text-muted">
              {WEEKDAYS.map((d) => (
                <div key={d} className="px-3 py-2">
                  {d}
                </div>
              ))}
            </div>
            <div data-calendario className="grid grid-cols-7 gap-px bg-surface-2">
              {cells.map((day, i) =>
                day ? (
                  <DropDay key={day} day={day} className="min-h-[112px] bg-surface p-1.5">
                    <div
                      className={cx(
                        "tabular mb-1 px-1.5 text-sm",
                        day === today ? "font-semibold text-accent" : "text-muted",
                      )}
                    >
                      {Number(day.slice(8))}
                    </div>
                    {(byDay.get(day) ?? []).map((e, k) => (
                      <Entry
                        key={`${e.move?.kind === "pauta" ? e.move.id : k}-${e.title}`}
                        e={e}
                        showClient={!clientId}
                        movable={movable(e)}
                      />
                    ))}
                  </DropDay>
                ) : (
                  <div key={i} className="min-h-[112px] bg-bg/60 p-1.5" />
                ),
              )}
            </div>
          </Card>
          {/* Celular: lista por dia. */}
          <ol data-calendario className="flex flex-col gap-3 md:hidden">
            {[...byDay.entries()].map(([day, list]) => (
              <li key={day}>
                <Card>
                  <div
                    className={cx(
                      "border-b border-line px-4 py-2 text-sm font-medium",
                      day === today ? "text-accent" : "text-muted",
                    )}
                  >
                    {new Intl.DateTimeFormat("pt-BR", {
                      weekday: "long",
                      day: "numeric",
                      month: "short",
                      timeZone: "UTC",
                    }).format(new Date(`${day}T12:00:00Z`))}
                  </div>
                  <div className="p-2">
                    {list.map((e, k) => (
                      <Entry
                        key={`${e.move?.kind === "pauta" ? e.move.id : k}-${e.title}`}
                        e={e}
                        showClient={!clientId}
                        movable={movable(e)}
                      />
                    ))}
                  </div>
                </Card>
              </li>
            ))}
          </ol>
        </>
      )}
      <FeedPanel active={(await calendarFeedStatus(auth)).active} />
    </>
  );
}
