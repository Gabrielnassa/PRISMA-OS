import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireAuth } from "@/server/auth/next";
import { can } from "@/server/authz/permissions";
import { NotFoundError } from "@/server/errors";
import { getLandingPage } from "@/server/services/landing-pages";
import { InlineAction } from "@/components/inline-action";
import { Termo } from "@/components/termo";
import {
  Alert,
  Card,
  CardHeader,
  EmptyState,
  PageHeader,
  SectionTitle,
  Stat,
  StatGroup,
  Table,
  Td,
  Th,
  formatDateTime,
  formatNumber,
} from "@/components/ui";
import { formatMetric } from "@/lib/metrics";
import { deletePageAction } from "../../actions";
import { EditPageForm, RotateToken } from "../page-form";

export const metadata: Metadata = { title: "Página de destino" };

/** Com menos visitas que isso, a diferença entre dois botões pode ser só acaso. */
const MIN_VISITS = 100;

const day = (d: string | null) => (d ? d.split("-").reverse().join("/") : "—");
const num = "tabular text-right font-mono";

export default async function LandingPageDetail({ params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAuth();
  const { id } = await params;
  const p = await getLandingPage(auth, id).catch((err) => {
    if (err instanceof NotFoundError) notFound();
    throw err;
  });
  const manage = can(auth.role, "leads.manage");
  const few = p.ctas.length > 1 && p.ctas.some((c) => c.visits < MIN_VISITS);
  return (
    <>
      <PageHeader
        eyebrow={
          <Link href="/leads/paginas" className="hover:text-fg">
            Páginas de destino / {p.clientName}
          </Link>
        }
        title={p.name}
      />
      <p className="mb-4 text-base text-muted">
        <a href={p.url} target="_blank" rel="noreferrer noopener" className="break-all hover:text-fg hover:underline">
          {p.url}
        </a>
        {p.goal ? ` · ${p.goal}` : ""}
      </p>
      {!p.active ? (
        <div className="mb-4">
          <Alert tone="warning" title="Recebimento pausado">
            Leads e visitas enviados agora são recusados.
          </Alert>
        </div>
      ) : null}
      <StatGroup className="mb-6">
        <Stat label="Visitas em 30 dias" value={formatNumber(p.visits)} />
        <Stat label="Leads" value={formatNumber(p.leads)} />
        <Stat
          label="Conversão"
          value={
            <span title={p.conversion.reason ?? undefined}>{formatMetric("conv_pagina", p.conversion.value)}</span>
          }
        />
        <Link
          href={`/leads?cliente=${p.clientId}&pagina_destino=${p.id}`}
          className="self-center text-sm text-muted hover:text-fg hover:underline"
        >
          Ver leads desta página
        </Link>
      </StatGroup>
      {p.days.length === 0 ? (
        <EmptyState
          title="Nenhuma visita nem lead ainda"
          description="Depois de colar o código no site, envie um teste pelo formulário para conferir."
        />
      ) : (
        <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <section className="min-w-0">
            <SectionTitle>
              Comparação de botões (<Termo id="cta">CTA</Termo>)
            </SectionTitle>
            <Table>
              <thead>
                <tr>
                  <Th>Texto</Th>
                  <Th>Período</Th>
                  <Th className="text-right">Visitas</Th>
                  <Th className="text-right">Leads</Th>
                  <Th className="text-right">Conversão</Th>
                </tr>
              </thead>
              <tbody>
                {p.ctas.map((c) => (
                  <tr key={c.ctaText}>
                    <Td>
                      {c.ctaText || <span className="text-muted">Sem texto informado</span>}
                      {c.ctaText === p.ctaText ? <span className="text-muted"> · atual</span> : null}
                    </Td>
                    <Td className="tabular whitespace-nowrap text-muted">
                      {day(c.from)} a {day(c.to)}
                    </Td>
                    <Td className={num}>{formatNumber(c.visits)}</Td>
                    <Td className={num}>{formatNumber(c.leads)}</Td>
                    <Td className={num}>
                      <span title={c.conversion.reason ?? undefined}>
                        {formatMetric("conv_pagina", c.conversion.value)}
                      </span>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
            {few ? (
              <p className="mt-2 text-sm text-muted">
                Ainda são poucas visitas (menos de {MIN_VISITS} em algum texto): a diferença pode ser acaso.
              </p>
            ) : null}
          </section>
          <section className="min-w-0">
            <SectionTitle>Dia a dia</SectionTitle>
            <div className="max-h-80 overflow-y-auto">
              <Table>
                <thead>
                  <tr>
                    <Th>Dia</Th>
                    <Th className="text-right">Visitas</Th>
                    <Th className="text-right">Leads</Th>
                  </tr>
                </thead>
                <tbody>
                  {p.days.map((d) => (
                    <tr key={d.day}>
                      <Td className="tabular">{day(d.day)}</Td>
                      <Td className={num}>{formatNumber(d.visits)}</Td>
                      <Td className={num}>{formatNumber(d.leads)}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </div>
          </section>
        </div>
      )}
      {manage ? (
        <div className="mt-8 grid items-start gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader title="Dados da página" />
            <EditPageForm
              pageId={p.id}
              active={p.active}
              values={{ name: p.name, url: p.url, goal: p.goal, ctaText: p.ctaText, consentText: p.consentText }}
            />
          </Card>
          <Card>
            <CardHeader
              title="Endereço de recebimento"
              description={`Gerado em ${formatDateTime(p.tokenAt)}`}
              actions={
                <InlineAction
                  action={deletePageAction}
                  fields={{ pageId: p.id }}
                  label="Excluir página"
                  tone="danger"
                  confirmMessage="Excluir esta página? O endereço para de receber e a contagem de visitas é apagada. Os leads continuam."
                />
              }
            />
            <RotateToken pageId={p.id} ctaText={p.ctaText} consentText={p.consentText} />
          </Card>
        </div>
      ) : null}
    </>
  );
}
