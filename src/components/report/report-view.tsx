import { Fragment } from "react";
import { RESULT_LABELS } from "@/lib/ads/results";
import type { MonthlyReport } from "@/server/services/reports";
import { NETWORK_LABELS } from "@/server/services/social-accounts";
import { KIND_LABELS } from "@/lib/partners";
import { monthLabel } from "@/lib/content/editorial";

const fmt = (n: number) => n.toLocaleString("pt-BR");
const date = (iso: string) =>
  new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "America/Sao_Paulo" }).format(
    new Date(iso),
  );
const hours = (h: number | null) =>
  h === null
    ? "—"
    : h < 48
      ? `${h.toLocaleString("pt-BR", { maximumFractionDigits: 1 })} h`
      : `${(h / 24).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} dias`;

function Kpi({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-md border border-line px-4 py-3.5">
      <div className="text-sm text-muted">{label}</div>
      <div className="mt-1 text-lg leading-none font-semibold text-fg">{value}</div>
      {hint ? <div className="mt-1.5 text-xs text-muted">{hint}</div> : null}
    </div>
  );
}

const money = (v: number, currency: string) => v.toLocaleString("pt-BR", { style: "currency", currency });

/** "1.240 (12% a mais que no mês anterior)". */
function versus(now: number, before: number | undefined): string {
  if (!before) return fmt(now);
  const change = Math.round((now / before - 1) * 100);
  if (change === 0) return `${fmt(now)} (igual ao mês anterior)`;
  return `${fmt(now)} (${fmt(Math.abs(change))}% a ${change > 0 ? "mais" : "menos"} que no mês anterior)`;
}

/** " (120 a mais desde 30/12)". */
function followersChange(f: MonthlyReport["followers"][number]): string {
  if (f.change === null || !f.since) return "";
  const since = date(`${f.since}T12:00:00Z`);
  if (f.change === 0) return ` (igual a ${since})`;
  return ` (${fmt(Math.abs(f.change))} a ${f.change > 0 ? "mais" : "menos"} desde ${since})`;
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-line py-2">
      <dt className="text-muted">{label}</dt>
      <dd className="tabular font-medium text-fg">{value}</dd>
    </div>
  );
}

/**
 * Relatório do mês em formato de documento claro (bom para imprimir em PDF e
 * para o cliente ler no celular). `coverSrc` monta o endereço da capa de
 * cada peça (interno com login ou o do link público).
 */
export function ReportView({
  r,
  coverSrc,
}: {
  r: MonthlyReport;
  coverSrc: (p: MonthlyReport["pieces"][number]) => string;
}) {
  const posted = r.posts.length;
  return (
    <article className="mx-auto max-w-4xl px-6 py-10 text-fg sm:px-10 print:max-w-none print:px-0 print:py-0">
      <header className="border-b border-line pb-6">
        <div className="text-sm text-muted">{r.organizationName}</div>
        <h1 className="mt-1 text-lg leading-tight font-semibold text-fg">
          Relatório de {monthLabel(r.month).toLowerCase()}
        </h1>
        <div className="mt-1 text-md text-muted">{r.clientName}</div>
      </header>

      <section className="mt-8 grid grid-cols-2 gap-3 md:grid-cols-4" aria-label="Resumo">
        <Kpi
          label="Peças entregues"
          value={r.contracted ? `${r.delivered} de ${r.contracted}` : fmt(r.delivered)}
          hint={r.videosDone ? `inclui ${r.videosDone === 1 ? "1 vídeo" : `${r.videosDone} vídeos`}` : undefined}
        />
        <Kpi
          label="Publicações"
          value={fmt(posted)}
          hint={posted ? [...new Set(r.posts.map((p) => NETWORK_LABELS[p.network]))].join(", ") : "pelo sistema"}
        />
        <Kpi
          label="Alcance e visualizações"
          value={r.totals.withMetrics ? fmt(r.totals.reach + r.totals.views) : "—"}
          hint={r.totals.withMetrics ? undefined : "sem métricas no mês"}
        />
        <Kpi
          label="Interações"
          value={
            r.totals.withMetrics ? fmt(r.totals.likes + r.totals.comments + r.totals.shares + r.totals.saves) : "—"
          }
          hint={
            r.totals.withMetrics ? `${fmt(r.totals.likes)} curtidas · ${fmt(r.totals.comments)} comentários` : undefined
          }
        />
      </section>

      <section className="mt-10 break-inside-avoid">
        <h2 className="text-md font-semibold text-fg">Peças aprovadas</h2>
        {r.pieces.length ? (
          <ul className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4">
            {r.pieces.map((p) => (
              <li key={p.contentId} className="break-inside-avoid">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={coverSrc(p)}
                  alt={`Capa de ${p.title}`}
                  className="aspect-[4/5] w-full rounded-md border border-line bg-surface object-cover"
                  loading="lazy"
                />
                <div className="mt-1.5 text-base leading-snug font-medium text-fg">{p.title}</div>
                <div className="text-xs text-muted">
                  {p.format} ·{" "}
                  {p.plannedDate
                    ? `pauta de ${date(`${p.plannedDate}T12:00:00Z`)}`
                    : `aprovada em ${date(p.approvedAt)}`}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-base text-muted">Nenhuma peça aprovada neste mês.</p>
        )}
      </section>

      <section className="mt-10 break-inside-avoid">
        <h2 className="text-md font-semibold text-fg">Publicações</h2>
        {posted ? (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-base sm:min-w-[560px]">
              <thead>
                <tr className="border-b border-line text-sm text-muted">
                  <th className="py-2 pr-3 font-medium">Data</th>
                  <th className="hidden py-2 pr-3 font-medium sm:table-cell">Rede</th>
                  <th className="py-2 pr-3 font-medium">Peça</th>
                  <th className="py-2 pr-3 text-right font-medium">Alcance</th>
                  <th className="hidden py-2 pr-3 text-right font-medium sm:table-cell">Curtidas</th>
                  <th className="hidden py-2 text-right font-medium sm:table-cell">Comentários</th>
                </tr>
              </thead>
              <tbody>
                {r.posts.map((p) => (
                  <tr key={p.id} className="border-b border-line">
                    <td className="tabular py-2 pr-3 text-muted">{date(p.publishedAt)}</td>
                    <td className="hidden py-2 pr-3 sm:table-cell">{NETWORK_LABELS[p.network]}</td>
                    <td className="py-2 pr-3">
                      {p.url ? (
                        <a
                          href={p.url}
                          className="text-fg underline decoration-line underline-offset-2"
                          target="_blank"
                          rel="noreferrer"
                        >
                          {p.title}
                        </a>
                      ) : (
                        p.title
                      )}
                      <span className="block text-sm text-muted sm:hidden">
                        {[
                          NETWORK_LABELS[p.network],
                          p.metrics?.likes !== undefined ? `${fmt(p.metrics.likes)} curtidas` : "",
                          p.metrics?.comments !== undefined ? `${fmt(p.metrics.comments)} comentários` : "",
                        ]
                          .filter(Boolean)
                          .join(", ")}
                      </span>
                    </td>
                    <td className="tabular py-2 pr-3 text-right">
                      {p.metrics?.reach !== undefined || p.metrics?.views !== undefined
                        ? fmt((p.metrics?.reach ?? 0) + (p.metrics?.views ?? 0))
                        : "—"}
                    </td>
                    <td className="tabular hidden py-2 pr-3 text-right sm:table-cell">
                      {p.metrics?.likes !== undefined ? fmt(p.metrics.likes) : "—"}
                    </td>
                    <td className="tabular hidden py-2 text-right sm:table-cell">
                      {p.metrics?.comments !== undefined ? fmt(p.metrics.comments) : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="mt-2 text-base text-muted">Nenhuma publicação feita pelo sistema neste mês.</p>
        )}
      </section>

      {r.followers.length ? (
        <section data-dia className="mt-10 break-inside-avoid">
          <h2 className="text-md font-semibold text-fg">Crescimento dos perfis</h2>
          <dl className="mt-3 border-t border-line text-base">
            {r.followers.map((f) => (
              <Row
                key={`${f.network}-${f.label}`}
                label={`${NETWORK_LABELS[f.network]}${f.label ? `, ${f.label}` : ""}`}
                value={`${fmt(f.followers)} ${f.network === "youtube" ? "inscritos" : "seguidores"}${followersChange(f)}`}
              />
            ))}
          </dl>
        </section>
      ) : null}

      <section className="mt-10 grid break-inside-avoid gap-3 sm:grid-cols-3">
        <Kpi
          label="Aprovadas"
          value={fmt(r.approvals.approved)}
          hint={r.approvals.byClient ? `${fmt(r.approvals.byClient)} pelo link do cliente` : undefined}
        />
        <Kpi label="Ajustes pedidos" value={fmt(r.approvals.adjustments)} />
        <Kpi label="Tempo médio até a decisão" value={hours(r.approvals.avgHours)} />
      </section>

      {r.ads || r.leads ? (
        <section data-dia className="mt-10 break-inside-avoid">
          <h2 className="text-md font-semibold text-fg">Anúncios e leads</h2>
          <dl className="mt-3 border-t border-line text-base">
            {(r.ads ?? []).map((a) => (
              <Fragment key={a.currency}>
                <Row label="Investimento em anúncios" value={money(a.spend, a.currency)} />
                {a.results.map((x) => (
                  <Row
                    key={x.type}
                    label={`Resultado: ${RESULT_LABELS[x.type].many}`}
                    value={`${x.count.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}${x.cost === null ? "" : `, a ${money(x.cost, a.currency)} cada`}`}
                  />
                ))}
              </Fragment>
            ))}
            {r.leads ? (
              <>
                <Row label="Leads recebidos" value={fmt(r.leads.received)} />
                <Row label="Leads que viraram clientes" value={fmt(r.leads.customers)} />
              </>
            ) : null}
          </dl>
        </section>
      ) : null}

      {r.seo ? (
        <section className="mt-10 break-inside-avoid">
          <h2 className="text-md font-semibold text-fg">Busca no Google</h2>
          <dl className="mt-3 border-t border-line text-base">
            <Row label="Visitas ao site pela busca" value={versus(r.seo.clicks, r.seo.before?.clicks)} />
            <Row label="Vezes em que o site apareceu" value={versus(r.seo.impressions, r.seo.before?.impressions)} />
            {r.seo.position === null ? null : (
              <Row label="Posição média" value={r.seo.position.toLocaleString("pt-BR", { maximumFractionDigits: 1 })} />
            )}
          </dl>
          {r.seo.until ? (
            <p className="mt-2 text-sm text-muted">Números do Google até {date(`${r.seo.until}T12:00:00Z`)}.</p>
          ) : null}
        </section>
      ) : null}

      {r.partners ? (
        <section className="mt-10 break-inside-avoid">
          <h2 className="text-md font-semibold text-fg">Parcerias e imprensa</h2>
          <ul className="mt-3 border-t border-line text-base">
            {r.partners.map((p) => (
              <li
                key={p.id}
                className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 border-b border-line py-2"
              >
                <span className="min-w-0 break-words">
                  {p.url ? (
                    <a
                      href={p.url}
                      className="text-fg underline decoration-line underline-offset-2"
                      target="_blank"
                      rel="noreferrer"
                    >
                      {p.title}
                    </a>
                  ) : (
                    p.title
                  )}
                </span>
                <span className="text-sm text-muted">
                  {p.name}, {KIND_LABELS[p.kind].toLowerCase()} · {date(`${p.deliveredOn}T12:00:00Z`)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {r.editorial.planned ? (
        <p className="mt-6 text-base text-muted">
          Linha editorial {r.editorial.approved ? "aprovada" : "em rascunho"}: {r.editorial.done} de{" "}
          {r.editorial.planned} pautas em produção ou prontas.
        </p>
      ) : null}

      <footer className="mt-12 break-before-avoid border-t border-line pt-4 text-xs leading-relaxed text-muted">
        Gerado em{" "}
        {new Intl.DateTimeFormat("pt-BR", { dateStyle: "long", timeZone: "America/Sao_Paulo" }).format(new Date())}.
        Métricas das publicações feitas pelo sistema, lidas nas APIs oficiais de cada rede.
        {r.seo ? " Busca: Google Search Console." : ""}
      </footer>
    </article>
  );
}
