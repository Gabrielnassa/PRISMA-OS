import Link from "next/link";
import type { Metadata } from "next";
import { requireAuth } from "@/server/auth/next";
import { can } from "@/server/authz/permissions";
import { listClients } from "@/server/services/clients";
import { listCompetitors } from "@/server/services/competitors";
import { FilterForm } from "@/components/filter-form";
import { Card, CardHeader, EmptyState, PageHeader, Select, Table, Td, Th } from "@/components/ui";
import { COMPARE_DAYS, type Pace } from "@/lib/competitors";
import { NewCompetitorForm } from "./forms";

export const metadata: Metadata = { title: "Concorrentes" };

const n = (v: number | null | undefined) => (v === null || v === undefined ? "—" : v.toLocaleString("pt-BR"));

function PaceCells({ pace }: { pace: Pace | null }) {
  return (
    <>
      <Td className="tabular text-right">{n(pace?.perWeek)}</Td>
      <Td className="tabular text-right">{n(pace?.averageInteractions)}</Td>
    </>
  );
}

export default async function CompetitorsPage({ searchParams }: { searchParams: Promise<{ cliente?: string }> }) {
  const auth = await requireAuth();
  const { cliente } = await searchParams;
  const clients = (await listClients(auth)).filter((c) => c.status !== "archived");
  const client = clients.find((c) => c.id === cliente) ?? (clients.length === 1 ? clients[0] : undefined);
  const { items, own } = await listCompetitors(auth, client?.id);
  const manage = can(auth.role, "competitors.manage");
  return (
    <>
      <PageHeader
        title="Concorrentes"
        description="Números públicos do Instagram, lidos uma vez por dia, e os anúncios que a equipe viu."
      />
      <div className={manage ? "grid items-start gap-6 xl:grid-cols-[1fr_22rem]" : ""}>
        <div className="min-w-0">
          {clients.length > 1 ? (
            <FilterForm className="mb-4 max-w-xs" action="/concorrentes" role="search">
              <Select name="cliente" defaultValue={client?.id ?? ""} aria-label="Cliente">
                <option value="">Todos os clientes</option>
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </FilterForm>
          ) : null}
          {items.length ? (
            <>
              <Table>
                <thead>
                  <tr>
                    <Th scope="col">Perfil</Th>
                    <Th scope="col" className="text-right">
                      Seguidores
                    </Th>
                    <Th scope="col" className="text-right">
                      Posts por semana
                    </Th>
                    <Th scope="col" className="text-right">
                      Interações por post
                    </Th>
                    <Th scope="col" className="text-right">
                      Anúncios no ar
                    </Th>
                  </tr>
                </thead>
                <tbody>
                  {client && own ? (
                    <tr className="bg-surface">
                      <Td>
                        <span className="font-medium text-fg">{client.name}</span>
                        <span className="block text-sm text-muted">Seu cliente</span>
                      </Td>
                      <Td className="text-right">—</Td>
                      <PaceCells pace={own} />
                      <Td className="text-right">—</Td>
                    </tr>
                  ) : null}
                  {items.map((c) => (
                    <tr key={c.id} className="hover:bg-surface">
                      <Td className="min-w-44">
                        <Link href={`/concorrentes/${c.id}`} className="font-medium text-fg hover:underline">
                          {c.name}
                        </Link>
                        <span className="block text-sm text-muted">
                          {[c.instagram ? `@${c.instagram}` : "Sem Instagram", client ? "" : c.clientName]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                        {c.syncError ? <span className="block text-sm text-warn">Última leitura falhou</span> : null}
                      </Td>
                      <Td className="tabular text-right">
                        {n(c.followers)}
                        {c.followersChange ? (
                          <span className="block text-sm text-muted">
                            {c.followersChange > 0 ? "+" : ""}
                            {n(c.followersChange)}
                          </span>
                        ) : null}
                      </Td>
                      <PaceCells pace={c.pace} />
                      <Td className="tabular text-right">{n(c.runningAds)}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
              <p className="mt-3 text-sm text-muted">
                Posts e interações dos últimos {COMPARE_DAYS} dias. Interações são curtidas e comentários; perfis que
                escondem as curtidas ficam sem média.
              </p>
            </>
          ) : (
            <EmptyState
              title={client ? `Nenhum concorrente de ${client.name}.` : "Nenhum concorrente cadastrado."}
              description={
                manage
                  ? "Cadastre de três a cinco perfis que disputam o mesmo público para comparar o ritmo."
                  : undefined
              }
            />
          )}
        </div>
        {manage && clients.length ? (
          <Card>
            <CardHeader title="Novo concorrente" />
            <NewCompetitorForm
              key={client?.id}
              clients={clients.map((c) => ({ id: c.id, name: c.name }))}
              clientId={client?.id ?? ""}
            />
          </Card>
        ) : null}
      </div>
    </>
  );
}
