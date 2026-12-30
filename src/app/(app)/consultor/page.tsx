import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAuth } from "@/server/auth/next";
import { can } from "@/server/authz/permissions";
import { NotFoundError, ValidationError } from "@/server/errors";
import { assessAll, consultantView } from "@/server/services/consultant";
import { EmptyState, LinkButton, PageHeader, Table, Td, Th } from "@/components/ui";
import { ClientView } from "./client-view";

export const metadata: Metadata = { title: "Consultor" };

const count = (n: number, tone: string) => <span className={n ? tone : "text-faint"}>{n || "–"}</span>;

export default async function ConsultantPage({ searchParams }: { searchParams: Promise<{ cliente?: string }> }) {
  const auth = await requireAuth();
  const { cliente } = await searchParams;
  if (cliente) {
    if (!/^[0-9a-f-]{36}$/i.test(cliente)) notFound();
    const view = await consultantView(auth, cliente).catch((err) => {
      if (err instanceof NotFoundError || err instanceof ValidationError) notFound();
      throw err;
    });
    return (
      <>
        <PageHeader
          eyebrow={
            <Link href="/consultor" className="hover:text-fg">
              Consultor
            </Link>
          }
          title={view.clientName}
          actions={
            <LinkButton href={`/clientes/${view.clientId}`} variant="secondary" size="sm">
              Abrir cliente
            </LinkButton>
          }
        />
        <ClientView key={cliente} initial={view} />
      </>
    );
  }
  const clients = await assessAll(auth);
  return (
    <>
      <PageHeader
        title="Consultor"
        description="O que está ruim, o que dá para melhorar e o que vai bem em cada cliente, com o número que sustenta. Abra um cliente para conversar ou pedir a análise da equipe."
      />
      {clients.length === 0 ? (
        <EmptyState
          title="Nenhum cliente para analisar"
          action={
            can(auth.role, "client.create") ? (
              <LinkButton href="/clientes" variant="secondary" size="sm">
                Cadastrar cliente
              </LinkButton>
            ) : undefined
          }
        />
      ) : (
        <Table>
          <thead>
            <tr>
              <Th>Cliente</Th>
              <Th className="text-right">Ruim</Th>
              <Th className="text-right">Melhorar</Th>
              <Th className="text-right">Bom</Th>
              <Th>Comece por</Th>
            </tr>
          </thead>
          <tbody>
            {clients.map((c) => {
              const first = c.findings.find((f) => f.tone !== "bom");
              return (
                <tr key={c.clientId} className="hover:bg-surface-2">
                  <Td className="whitespace-nowrap">
                    <Link
                      href={`/consultor?cliente=${c.clientId}`}
                      className="font-medium underline-offset-4 hover:underline"
                    >
                      {c.clientName}
                    </Link>
                  </Td>
                  <Td className="text-right font-mono text-sm">{count(c.counts.ruim, "text-danger")}</Td>
                  <Td className="text-right font-mono text-sm">{count(c.counts.melhorar, "text-warn")}</Td>
                  <Td className="text-right font-mono text-sm">{count(c.counts.bom, "text-fg")}</Td>
                  <Td>
                    {first ? (
                      <div className="min-w-60">
                        <Link href={first.href} className="underline-offset-4 hover:underline">
                          {first.title}
                        </Link>
                        <span className="block text-sm text-muted">{first.action}</span>
                      </div>
                    ) : (
                      <span className="text-muted">Nada pendente.</span>
                    )}
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}
    </>
  );
}
