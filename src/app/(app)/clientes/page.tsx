import Link from "next/link";
import type { Metadata } from "next";
import { requireAuth } from "@/server/auth/next";
import { listClients } from "@/server/services/clients";
import { can } from "@/server/authz/permissions";
import { Alert, Badge, Card, CardHeader, EmptyState, PageHeader, SortTh, Table, Td, cx } from "@/components/ui";
import { monthByClient } from "@/server/services/month";
import { currentMonth } from "@/server/services/editorial";
import { nextDir, parseSort, type Sort } from "@/lib/sort";
import { CreateClientForm } from "./create-client-form";

export const metadata: Metadata = { title: "Clientes" };

const STATUS = {
  active: { label: "Ativo", tone: "success" },
  paused: { label: "Pausado", tone: "warning" },
  archived: { label: "Arquivado", tone: "neutral" },
} as const;

const SORTS = {
  nome: "asc",
  segmento: "asc",
  situacao: "asc",
  conteudos: "desc",
  aprovacao: "desc",
  pacote: "asc",
} as const satisfies Record<string, Sort["dir"]>;
type SortKey = keyof typeof SORTS;
const STATUS_ORDER = { active: 0, paused: 1, archived: 2 } as const;

export default async function ClientsPage({
  searchParams,
}: {
  searchParams: Promise<{ arquivados?: string; excluido?: string; erro?: string; ordem?: string; dir?: string }>;
}) {
  const auth = await requireAuth();
  const { arquivados, excluido, erro, ...raw } = await searchParams;
  const [list, months] = await Promise.all([
    listClients(auth, { includeArchived: arquivados === "1" }),
    monthByClient(auth, currentMonth()),
  ]);
  const month = new Map(months.map((m) => [m.clientId, m]));
  const sort: Sort<SortKey> = parseSort(SORTS, raw) ?? { key: "nome", dir: "asc" };
  // Nulo (sem segmento, sem pacote) fica sempre no fim.
  const value = (c: (typeof list)[number]): string | number | null => {
    const m = month.get(c.id);
    switch (sort.key) {
      case "nome":
        return c.name;
      case "segmento":
        return c.segment || null;
      case "situacao":
        return STATUS_ORDER[c.status];
      case "conteudos":
        return c.contentCount;
      case "aprovacao":
        return c.pendingApprovals;
      case "pacote":
        return m?.contracted ? m.produced / m.contracted : null;
    }
  };
  const clients = [...list].sort((a, b) => {
    const [x, y] = [value(a), value(b)];
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    const n = typeof x === "string" ? x.localeCompare(String(y), "pt-BR") : x - Number(y);
    return sort.dir === "asc" ? n : -n;
  });
  const sortHref = (k: SortKey) =>
    `/clientes?${new URLSearchParams({
      ...(arquivados === "1" ? { arquivados } : {}),
      ordem: k,
      dir: nextDir(SORTS, sort, k),
    })}`;
  return (
    <>
      <PageHeader
        title="Clientes"
        actions={
          <Link
            href={arquivados === "1" ? "/clientes" : "/clientes?arquivados=1"}
            className="text-base text-muted hover:text-fg"
          >
            {arquivados === "1" ? "Ocultar arquivados" : "Mostrar arquivados"}
          </Link>
        }
      />
      {erro ? (
        <div className="mb-6">
          <Alert tone="danger" title="A conexão não foi concluída">
            {erro.slice(0, 400)}
          </Alert>
        </div>
      ) : null}
      {excluido === "1" ? (
        <div className="mb-6">
          <Alert tone="success" title="Cliente excluído">
            O cliente e tudo o que era dele foram apagados.
          </Alert>
        </div>
      ) : null}
      {can(auth.role, "client.create") ? (
        <Card className="mb-6">
          <CardHeader title="Novo cliente" />
          <CreateClientForm />
        </Card>
      ) : null}
      {clients.length === 0 ? (
        <EmptyState
          title="Nenhum cliente disponível"
          description={
            can(auth.role, "client.create")
              ? "Cadastre o primeiro cliente acima."
              : "Peça ao administrador acesso aos clientes com que você trabalha."
          }
        />
      ) : (
        <Card>
          <Table>
            <thead>
              <tr>
                <SortTh column="nome" sort={sort} href={sortHref}>
                  Cliente
                </SortTh>
                <SortTh column="segmento" sort={sort} href={sortHref}>
                  Segmento
                </SortTh>
                <SortTh column="situacao" sort={sort} href={sortHref}>
                  Situação
                </SortTh>
                <SortTh column="conteudos" sort={sort} href={sortHref} className="text-right">
                  Conteúdos
                </SortTh>
                <SortTh column="aprovacao" sort={sort} href={sortHref} className="text-right">
                  Aguardando aprovação
                </SortTh>
                <SortTh column="pacote" sort={sort} href={sortHref}>
                  Pacote do mês
                </SortTh>
              </tr>
            </thead>
            <tbody>
              {clients.map((c) => (
                <tr key={c.id} className="transition-colors hover:bg-surface/50">
                  <Td>
                    <Link href={`/clientes/${c.id}`} className="font-medium text-fg underline-offset-4 hover:underline">
                      {c.name}
                    </Link>
                  </Td>
                  <Td>{c.segment || <span className="text-muted">—</span>}</Td>
                  <Td>
                    <Badge tone={STATUS[c.status].tone}>{STATUS[c.status].label}</Badge>
                  </Td>
                  <Td className="text-right">{c.contentCount}</Td>
                  <Td className="text-right">{c.pendingApprovals}</Td>
                  <Td className="min-w-[150px]">
                    {(() => {
                      const m = month.get(c.id);
                      if (!m || m.contracted === 0)
                        return (
                          <Link href={`/clientes/${c.id}?aba=editorial`} className="text-sm text-muted hover:text-fg">
                            Definir pacote
                          </Link>
                        );
                      const pct = Math.min(100, Math.round((m.produced / m.contracted) * 100));
                      return (
                        <Link
                          href={`/clientes/${c.id}?aba=editorial`}
                          className="block"
                          title={
                            m.plan === "approved"
                              ? "Linha editorial aprovada"
                              : m.plan === "draft"
                                ? "Linha editorial em rascunho"
                                : "Sem linha editorial no mês"
                          }
                        >
                          <span className="tabular text-sm text-fg">
                            {m.produced} de {m.contracted}
                          </span>
                          <span className="mt-1 block h-[3px] rounded-sm bg-surface-2">
                            <span
                              className={cx("block h-[3px] rounded-sm", pct >= 100 ? "bg-ok" : "bg-accent")}
                              style={{ width: `${pct}%` }}
                            />
                          </span>
                        </Link>
                      );
                    })()}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>
      )}
    </>
  );
}
