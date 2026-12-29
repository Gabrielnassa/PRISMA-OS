import Link from "next/link";
import type { Metadata } from "next";
import { requireAuth } from "@/server/auth/next";
import { can } from "@/server/authz/permissions";
import { listLandingPages } from "@/server/services/landing-pages";
import { Termo } from "@/components/termo";
import {
  Alert,
  Card,
  CardHeader,
  Dot,
  EmptyState,
  LinkButton,
  PageHeader,
  Table,
  Td,
  Th,
  formatNumber,
} from "@/components/ui";
import { formatMetric } from "@/lib/metrics";
import { LeadTabs } from "../tabs";
import { UtmBuilder } from "./utm-builder";

export const metadata: Metadata = { title: "Páginas de destino" };

export default async function LandingPagesPage({ searchParams }: { searchParams: Promise<{ excluida?: string }> }) {
  const auth = await requireAuth();
  const [pages, { excluida }] = await Promise.all([listLandingPages(auth), searchParams]);
  const manage = can(auth.role, "leads.manage");
  return (
    <>
      <PageHeader
        title="Páginas de destino"
        actions={manage ? <LinkButton href="/leads/paginas/nova">Nova página</LinkButton> : null}
      />
      <LeadTabs active="paginas" />
      {excluida === "1" ? (
        <div className="mb-4">
          <Alert tone="success" title="Página excluída">
            Os leads que vieram dela continuam na lista.
          </Alert>
        </div>
      ) : null}
      {pages.length === 0 ? (
        <EmptyState
          title="Nenhuma página ligada"
          description="Cada página ganha um endereço secreto que recebe os leads do formulário e conta as visitas."
        />
      ) : (
        <Table>
          <thead>
            <tr>
              <Th>
                <Termo id="lp">Página</Termo>
              </Th>
              <Th>Cliente</Th>
              <Th>
                <Termo id="cta">Botão</Termo>
              </Th>
              <Th>Situação</Th>
              <Th className="text-right">Visitas 30 dias</Th>
              <Th className="text-right">Leads 30 dias</Th>
              <Th className="text-right">Conversão</Th>
            </tr>
          </thead>
          <tbody>
            {pages.map((p) => (
              <tr key={p.id} className="hover:bg-surface">
                <Td>
                  <Link
                    href={`/leads/paginas/${p.id}`}
                    className="block max-w-64 truncate font-medium text-fg hover:underline"
                    title={p.url}
                  >
                    {p.name}
                  </Link>
                </Td>
                <Td>{p.clientName}</Td>
                <Td className="text-muted">
                  <span className="block max-w-52 truncate">{p.ctaText || "—"}</span>
                </Td>
                <Td>
                  <Dot tone={p.active ? "success" : "neutral"}>{p.active ? "Recebendo" : "Pausada"}</Dot>
                </Td>
                <Td className="tabular text-right font-mono">{formatNumber(p.visits)}</Td>
                <Td className="tabular text-right font-mono">{formatNumber(p.leads)}</Td>
                <Td className="tabular text-right font-mono">
                  <span title={p.conversion.reason ?? undefined}>
                    {formatMetric("conv_pagina", p.conversion.value)}
                  </span>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      <Card className="mt-8">
        <CardHeader
          title="Gerador de link com UTM"
          description="Use um link destes em cada anúncio e post: é ele que diz de onde o lead veio."
        />
        <UtmBuilder pages={pages.map((p) => ({ id: p.id, name: `${p.clientName} · ${p.name}`, url: p.url }))} />
      </Card>
    </>
  );
}
