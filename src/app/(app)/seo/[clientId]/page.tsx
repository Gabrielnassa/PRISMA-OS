import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireAuth } from "@/server/auth/next";
import { can } from "@/server/authz/permissions";
import { NotFoundError } from "@/server/errors";
import { getSeo, type SeoDetail } from "@/server/services/seo";
import { InlineAction } from "@/components/inline-action";
import { TrendChart } from "@/components/results/trend-chart";
import { Termo } from "@/components/termo";
import {
  Alert,
  Badge,
  EmptyState,
  PageHeader,
  SectionTitle,
  Stat,
  StatGroup,
  Table,
  Td,
  Th,
  formatRelative,
} from "@/components/ui";
import { shortDate } from "@/lib/ads/dates";
import {
  ctrOf,
  formatPercent,
  OPPORTUNITY_INFO,
  OPPORTUNITY_KINDS,
  pagePath,
  type SeoRow,
} from "@/lib/seo/opportunities";
import { Change, count, NUMBER, Position } from "../format";
import { syncSiteAction, unlinkSiteAction } from "../actions";

export const metadata: Metadata = { title: "SEO" };

const SHOWN = 25;

function Opportunities({ d, canCreate }: { d: SeoDetail; canCreate: boolean }) {
  return (
    <section>
      <SectionTitle>O que melhorar</SectionTitle>
      {d.opportunities.length === 0 ? (
        <p className="text-base text-muted">
          Nenhum ponto passou das regras neste período. Buscas com menos de 50 aparições não entram, porque a posição
          delas varia por acaso.
        </p>
      ) : (
        <div className="border-t border-line">
          {OPPORTUNITY_KINDS.map((kind) => {
            const items = d.opportunities.filter((o) => o.kind === kind);
            if (!items.length) return null;
            const info = OPPORTUNITY_INFO[kind];
            return (
              <div key={kind} className="grid gap-x-8 gap-y-3 border-b border-line py-4 lg:grid-cols-[16rem_1fr]">
                <div>
                  <h3 className="text-base font-medium text-fg">{info.title}</h3>
                  <p className="mt-1 text-sm text-muted">{info.action}</p>
                </div>
                <ul className="flex min-w-0 flex-col gap-3">
                  {items.map((o) => (
                    <li key={o.subject} className="min-w-0">
                      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
                        <span className="font-medium break-words text-fg">{o.subject}</span>
                        {canCreate && (kind === "content" || kind === "climb") ? (
                          <Link
                            href={`/criar?cliente=${d.site.clientId}&busca=${encodeURIComponent(o.subject.slice(0, 200))}`}
                            className="text-sm text-accent hover:underline"
                          >
                            Criar conteúdo<span className="sr-only"> sobre {o.subject}</span>
                          </Link>
                        ) : null}
                      </div>
                      <p className="text-base text-muted">{o.reason}</p>
                      {o.page && kind !== "split" && kind !== "falling" ? (
                        <p className="text-sm break-all text-muted">Página: {pagePath(o.page)}</p>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function Rows({ title, first, rows, note }: { title: string; first: string; rows: SeoRow[]; note?: string }) {
  const shown = rows.filter((r) => r.impressions > 0).slice(0, SHOWN);
  return (
    <section>
      <SectionTitle>{title}</SectionTitle>
      {shown.length === 0 ? (
        <EmptyState title="Nada neste período." />
      ) : (
        <Table>
          <thead>
            <tr>
              <Th scope="col">{first}</Th>
              <Th scope="col" className="text-right">
                Cliques
              </Th>
              <Th scope="col" className="text-right">
                Variação
              </Th>
              <Th scope="col" className="text-right">
                Aparições
              </Th>
              <Th scope="col" className="text-right">
                CTR
              </Th>
              <Th scope="col" className="text-right">
                Posição
              </Th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.value} className="hover:bg-surface">
                <Td className="min-w-56 break-words">{first === "Página" ? pagePath(r.value) : r.value}</Td>
                <Td className={NUMBER}>{count(r.clicks)}</Td>
                <Td className={NUMBER}>
                  <Change now={r.clicks} before={r.prevClicks} />
                </Td>
                <Td className={NUMBER}>{count(r.impressions)}</Td>
                <Td className={NUMBER}>{formatPercent(ctrOf(r))}</Td>
                <Td className={NUMBER}>
                  <Position now={r.position} before={r.prevPosition} />
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {note ? <p className="mt-2 text-sm text-muted">{note}</p> : null}
    </section>
  );
}

function Numbers({ d }: { d: SeoDetail }) {
  return (
    <section>
      <StatGroup>
        <Stat
          label="Cliques"
          value={count(d.now.clicks)}
          hint={<Change now={d.now.clicks} before={d.before.clicks} />}
        />
        <Stat
          label="Aparições"
          value={count(d.now.impressions)}
          hint={<Change now={d.now.impressions} before={d.before.impressions} />}
        />
        <Stat label={<Termo id="ctr">CTR</Termo>} value={formatPercent(ctrOf(d.now))} />
        <Stat label="Posição média" value={<Position now={d.now.position} before={d.before.position} />} />
        {d.brandShare === null ? null : (
          <Stat label="Buscas pelo nome" value={formatPercent(d.brandShare, 0)} hint="dos cliques" />
        )}
        {d.ai ? (
          <Stat
            label="Respostas por IA"
            value={count(d.ai.now.impressions)}
            hint={`aparições, ${count(d.ai.now.clicks)} cliques`}
          />
        ) : null}
      </StatGroup>
      <p className="mt-2 text-sm text-muted">
        De {shortDate(d.window!.since)} a {shortDate(d.window!.until)}, comparado com os 28 dias anteriores. O Google
        fecha os números com 2 a 3 dias de atraso.
      </p>
    </section>
  );
}

export default async function SeoClientPage({ params }: { params: Promise<{ clientId: string }> }) {
  const auth = await requireAuth();
  const { clientId } = await params;
  const d = await getSeo(auth, clientId).catch((err) => {
    if (err instanceof NotFoundError) notFound();
    throw err;
  });
  if (!d) notFound();
  const manage = can(auth.role, "seo.manage");
  const { site } = d;
  return (
    <>
      <PageHeader
        eyebrow={
          <Link href="/seo" className="hover:text-fg">
            SEO
          </Link>
        }
        title={d.clientName}
        actions={
          manage && !site.isDemo ? (
            <>
              <InlineAction
                action={unlinkSiteAction}
                fields={{ siteId: site.id }}
                label="Desligar site"
                tone="danger"
                confirmMessage={`Desligar ${site.name}? Os números dele saem do sistema. No Google nada muda.`}
              />
              {site.connected ? (
                <InlineAction
                  action={syncSiteAction}
                  fields={{ siteId: site.id }}
                  label="Atualizar agora"
                  pendingText="Pedindo..."
                  asButton
                />
              ) : null}
            </>
          ) : null
        }
      />
      <div className="flex flex-col gap-9">
        <div className="flex flex-col gap-4">
          <p className="flex flex-wrap items-center gap-x-2 text-base text-muted">
            <span className="break-all text-fg">{site.name}</span>
            {site.lastSyncedAt ? <span>atualizado {formatRelative(site.lastSyncedAt)}</span> : null}
            {site.isDemo ? <Badge>Dados de demonstração</Badge> : null}
          </p>
          {site.syncStatus === "error" ? (
            <Alert tone="danger" title="Números parados">
              {site.lastError}
            </Alert>
          ) : null}
          {d.window ? (
            <Numbers d={d} />
          ) : (
            <EmptyState
              title={site.syncStatus === "ok" ? "O Google ainda não tem números deste site." : "Lendo os números..."}
              description={
                site.syncStatus === "ok" ? "A leitura tenta de novo todo dia." : "Costuma levar menos de um minuto."
              }
            />
          )}
        </div>
        {d.window ? (
          <>
            <Opportunities d={d} canCreate={can(auth.role, "content.create")} />
            {d.weeks.length > 1 ? (
              <section>
                <SectionTitle aside="Cada ponto soma 7 dias, a partir da data">Cliques por semana</SectionTitle>
                <TrendChart
                  title="Cliques por semana"
                  points={d.weeks.map((w) => ({
                    label: shortDate(w.since),
                    value: w.clicks,
                    text: count(w.clicks),
                  }))}
                  format={count}
                />
              </section>
            ) : null}
            <Rows
              title="Buscas"
              first="Busca"
              rows={d.queries}
              note={`${d.totalQueries > SHOWN ? `As ${SHOWN} com mais cliques, de ${count(d.totalQueries)}. ` : ""}O Google esconde buscas feitas por poucas pessoas, então a soma fica menor que o total.`}
            />
            <Rows title="Páginas" first="Página" rows={d.pages} />
          </>
        ) : null}
      </div>
    </>
  );
}
