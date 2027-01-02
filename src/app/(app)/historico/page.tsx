import Link from "next/link";
import type { Metadata } from "next";
import { requireAuth } from "@/server/auth/next";
import { listClients } from "@/server/services/clients";
import { listHistory, teamActivity, type HistoryEntry } from "@/server/services/history";
import { AUDIT_GROUPS, AUDIT_LABELS } from "@/lib/audit-labels";
import {
  Card,
  EmptyState,
  PageHeader,
  SectionTitle,
  Select,
  Table,
  Td,
  Th,
  formatDateTime,
  formatRelative,
} from "@/components/ui";
import { FilterForm } from "@/components/filter-form";

export const metadata: Metadata = { title: "Atividade" };

/** Link para o que a ação tocou, quando faz sentido abrir. */
function target(e: HistoryEntry): string | null {
  const id = e.entityId;
  if (!id) return null;
  if (e.entityType === "content_item") return `/conteudos/${id}`;
  if (e.entityType === "approval" && typeof e.metadata.contentId === "string")
    return `/conteudos/${e.metadata.contentId}`;
  if (e.entityType === "client" && !e.action.endsWith(".deleted")) return `/clientes/${id}`;
  if (e.entityType === "lead" && e.action !== "lead.deleted") return `/leads/${id}`;
  if (e.entityType === "landing_page" && e.action !== "landing_page.deleted") return `/leads/paginas/${id}`;
  return null;
}

function detail(e: HistoryEntry): string {
  const m = e.metadata;
  const parts: string[] = [];
  if (typeof m.network === "string") parts.push(m.network);
  if (typeof m.account === "string") parts.push(m.account);
  if (typeof m.name === "string" && m.via === "client_link") parts.push(`${m.name} (cliente)`);
  if (typeof m.note === "string" && m.note) parts.push(`“${m.note.slice(0, 120)}”`);
  if (typeof m.filename === "string") parts.push(m.filename);
  if (typeof m.title === "string") parts.push(m.title);
  if (typeof m.from === "string" && typeof m.to === "string") parts.push(`${m.from} → ${m.to}`);
  if (typeof m.app === "string") parts.push(m.app);
  return parts.join(" · ");
}

interface Row {
  entry: HistoryEntry;
  /** Quantas vezes seguidas a mesma pessoa fez a mesma coisa no mesmo cliente. */
  times: number;
}

/** Repetições seguidas viram uma linha com a contagem; a mais recente dá a data. */
function collapse(items: HistoryEntry[]): Row[] {
  const rows: Row[] = [];
  for (const entry of items) {
    const last = rows.at(-1);
    const same =
      last &&
      last.entry.action === entry.action &&
      last.entry.actorName === entry.actorName &&
      last.entry.clientName === entry.clientName &&
      detail(last.entry) === detail(entry) &&
      (last.entry.entityId === entry.entityId || !target(entry));
    if (same) last.times++;
    else rows.push({ entry, times: 1 });
  }
  return rows;
}

export default async function HistoryPage({
  searchParams,
}: {
  searchParams: Promise<{ cliente?: string; tipo?: string; pessoa?: string; pagina?: string }>;
}) {
  const auth = await requireAuth();
  if (!auth.isPrincipal)
    return (
      <EmptyState
        title="Página desligada"
        description="A atividade da equipe só aparece para a conta que o servidor autorizar. Em agência nova, ninguém vê."
      />
    );
  const sp = await searchParams;
  const [clients, people] = await Promise.all([listClients(auth, { includeArchived: true }), teamActivity(auth)]);
  const personId = people.some((p) => p.userId === sp.pessoa) ? sp.pessoa : undefined;
  const clientId = clients.some((c) => c.id === sp.cliente) ? sp.cliente : undefined;
  const group = sp.tipo && sp.tipo in AUDIT_GROUPS ? sp.tipo : undefined;
  const page = Math.max(1, Number(sp.pagina) || 1);
  const { items, total, pageSize } = await listHistory(auth, { clientId, group, personId, page });
  const href = (p: number) =>
    `/historico?${new URLSearchParams({ ...(clientId ? { cliente: clientId } : {}), ...(group ? { tipo: group } : {}), ...(personId ? { pessoa: personId } : {}), pagina: String(p) })}`;
  return (
    <>
      <PageHeader
        title="Atividade"
        description="O que cada pessoa fez no sistema. Só a conta principal vê esta página."
      />
      <SectionTitle>Últimos 7 dias</SectionTitle>
      <Table>
        <thead>
          <tr>
            <Th>Pessoa</Th>
            <Th className="text-right">Entradas</Th>
            <Th className="text-right">Peças e pautas</Th>
            <Th className="text-right">Aprovações</Th>
            <Th className="text-right">Publicações</Th>
            <Th className="text-right">Outras</Th>
            <Th>Última ação</Th>
          </tr>
        </thead>
        <tbody>
          {people.map((p) => (
            <tr key={p.userId}>
              <Td>
                <Link href={`/historico?pessoa=${p.userId}`} className="font-medium text-fg hover:underline">
                  {p.name}
                </Link>
              </Td>
              {[p.logins, p.content, p.approvals, p.publications, p.other].map((n, i) => (
                <Td key={i} className="tabular text-right">
                  {n}
                </Td>
              ))}
              <Td className="text-muted">{p.lastAt ? formatRelative(p.lastAt) : "Nenhuma"}</Td>
            </tr>
          ))}
        </tbody>
      </Table>
      <SectionTitle className="mt-10">Registro completo</SectionTitle>
      <FilterForm className="mb-6 flex flex-wrap gap-2" action="/historico">
        <Select name="pessoa" defaultValue={personId ?? ""} aria-label="Pessoa" className="w-48">
          <option value="">Todas as pessoas</option>
          {people.map((p) => (
            <option key={p.userId} value={p.userId}>
              {p.name}
            </option>
          ))}
        </Select>
        <Select name="cliente" defaultValue={clientId ?? ""} aria-label="Cliente" className="w-60">
          <option value="">Todos os clientes</option>
          {clients.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
        <Select name="tipo" defaultValue={group ?? ""} aria-label="Tipo" className="w-48">
          <option value="">Tudo</option>
          {Object.entries(AUDIT_GROUPS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </Select>
      </FilterForm>
      {items.length === 0 ? (
        <EmptyState title="Nada registrado" />
      ) : (
        <Card>
          <ul className="divide-y divide-line">
            {collapse(items).map(({ entry: e, times }) => {
              const link = target(e);
              const d = detail(e);
              return (
                <li key={e.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-5 py-3 text-base">
                  <span className="tabular w-36 shrink-0 text-sm whitespace-nowrap text-muted">
                    {formatDateTime(e.createdAt)}
                  </span>
                  <span className="min-w-0 flex-1">
                    {link ? (
                      <Link href={link} className="font-medium text-fg hover:underline">
                        {AUDIT_LABELS[e.action] ?? e.action}
                      </Link>
                    ) : (
                      <span className="font-medium text-fg">{AUDIT_LABELS[e.action] ?? e.action}</span>
                    )}
                    {times > 1 ? <span className="tabular text-muted"> {times} vezes seguidas</span> : null}
                    {e.clientName ? <span className="text-muted"> · {e.clientName}</span> : null}
                    {d ? <span className="block truncate text-sm text-muted">{d}</span> : null}
                  </span>
                  <span className="shrink-0 text-sm text-muted">
                    {e.actorName ?? (e.actorType === "worker" ? "Sistema (fila)" : "Sistema")}
                  </span>
                </li>
              );
            })}
          </ul>
          <div className="flex items-center justify-between border-t border-line px-5 py-3 text-base text-muted">
            <span className="tabular">
              {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} de {total.toLocaleString("pt-BR")}
            </span>
            <span className="flex gap-4">
              {page > 1 ? (
                <Link href={href(page - 1)} className="hover:text-fg">
                  ← Anteriores
                </Link>
              ) : null}
              {page * pageSize < total ? (
                <Link href={href(page + 1)} className="hover:text-fg">
                  Mais antigos →
                </Link>
              ) : null}
            </span>
          </div>
        </Card>
      )}
    </>
  );
}
