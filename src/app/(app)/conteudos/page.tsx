import Link from "next/link";
import { pageParam } from "@/lib/page-param";
import type { Metadata } from "next";
import { requireAuth } from "@/server/auth/next";
import { CONTENT_SORTS, listContents, type ContentSortKey } from "@/server/services/content";
import { listClients } from "@/server/services/clients";
import { can } from "@/server/authz/permissions";
import { CONTENT_STATUSES, STATUS_LABELS, type ContentStatus } from "@/lib/content/status";
import { Alert, Button, Card, EmptyState, Input, LinkButton, PageHeader, Select } from "@/components/ui";
import { FilterForm } from "@/components/filter-form";
import { plural } from "@/lib/text";
import { ContentTable } from "@/components/content-table";
import { toContentRows } from "@/components/content-rows";
import { assignableMembers } from "@/server/services/tasks";
import { nextDir, parseSort, type Sort } from "@/lib/sort";
import { bulkContentsAction, deleteContentsAction } from "./actions";

export const metadata: Metadata = { title: "Conteúdos" };
const PAGE = 30;

export default async function ContentsPage({
  searchParams,
}: {
  searchParams: Promise<{
    cliente?: string;
    status?: string;
    q?: string;
    pagina?: string;
    ordem?: string;
    dir?: string;
    excluido?: string;
  }>;
}) {
  const auth = await requireAuth();
  const sp = await searchParams;
  const clients = await listClients(auth, { includeArchived: true });
  const clientId = clients.some((c) => c.id === sp.cliente) ? sp.cliente : undefined;
  const status = (CONTENT_STATUSES as readonly string[]).includes(sp.status ?? "")
    ? (sp.status as ContentStatus)
    : undefined;
  const page = pageParam(sp.pagina);
  const sort: Sort<ContentSortKey> = parseSort(CONTENT_SORTS, sp) ?? { key: "atualizado", dir: "desc" };
  const edit = can(auth.role, "content.edit");
  const [{ items, total }, members] = await Promise.all([
    listContents(auth, { clientId, status, search: sp.q, sort, limit: PAGE, offset: (page - 1) * PAGE }),
    // Sem cliente escolhido, cada peça pode ter uma equipe: só dá para passar para si.
    edit && clientId ? assignableMembers(auth, clientId) : [{ id: auth.userId, name: "Mim" }],
  ]);
  const qs = (p: number, s: Sort<ContentSortKey> = sort) => {
    const u = new URLSearchParams();
    if (clientId) u.set("cliente", clientId);
    if (status) u.set("status", status);
    if (sp.q) u.set("q", sp.q);
    if (s.key !== "atualizado" || s.dir !== "desc") {
      u.set("ordem", s.key);
      u.set("dir", s.dir);
    }
    if (p > 1) u.set("pagina", String(p));
    return `/conteudos?${u.toString()}`;
  };
  const sortHrefs = Object.fromEntries(
    (Object.keys(CONTENT_SORTS) as ContentSortKey[]).map((k) => [
      k,
      qs(1, { key: k, dir: nextDir(CONTENT_SORTS, sort, k) }),
    ]),
  ) as Record<ContentSortKey, string>;
  return (
    <>
      <PageHeader
        title="Conteúdos"
        actions={can(auth.role, "content.create") ? <LinkButton href="/criar">Criar conteúdo</LinkButton> : null}
      />
      <FilterForm className="mb-6 grid gap-2 md:grid-cols-[1fr_220px_220px_auto]" action="/conteudos">
        <label className="sr-only" htmlFor="q">
          Buscar
        </label>
        <Input id="q" name="q" defaultValue={sp.q ?? ""} placeholder="Buscar por título" />
        <Select name="cliente" defaultValue={clientId ?? ""} aria-label="Cliente">
          <option value="">Todos os clientes</option>
          {clients.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
        <Select name="status" defaultValue={status ?? ""} aria-label="Status">
          <option value="">Todos os status</option>
          {CONTENT_STATUSES.map((s) => (
            <option key={s} value={s}>
              {STATUS_LABELS[s]}
            </option>
          ))}
        </Select>
        {sp.ordem ? (
          <>
            <input type="hidden" name="ordem" value={sort.key} />
            <input type="hidden" name="dir" value={sort.dir} />
          </>
        ) : null}
        <Button type="submit" variant="secondary">
          Buscar
        </Button>
      </FilterForm>
      {sp.excluido === "1" ? (
        <div className="mb-6">
          <Alert tone="success" title="Conteúdo excluído">
            A peça, suas versões, aprovações e comentários foram apagados.
          </Alert>
        </div>
      ) : null}
      {items.length === 0 ? (
        <EmptyState title="Nenhum conteúdo encontrado" description="Tente outros filtros." />
      ) : (
        <Card>
          <ContentTable
            items={toContentRows(items)}
            bulk={{
              members,
              onApply: edit ? bulkContentsAction : undefined,
              onDelete: can(auth.role, "content.delete") ? deleteContentsAction : undefined,
            }}
            sort={sort}
            sortHrefs={sortHrefs}
            footer={
              <div className="flex items-center justify-between px-5 py-3 text-base text-muted">
                <span>
                  {plural(total, "conteúdo", "conteúdos")} · página {page} de {Math.max(1, Math.ceil(total / PAGE))}
                </span>
                <span className="flex gap-3">
                  {page > 1 ? (
                    <Link href={qs(page - 1)} className="hover:text-fg">
                      ← Anterior
                    </Link>
                  ) : null}
                  {page * PAGE < total ? (
                    <Link href={qs(page + 1)} className="hover:text-fg">
                      Próxima →
                    </Link>
                  ) : null}
                </span>
              </div>
            }
          />
        </Card>
      )}
    </>
  );
}
