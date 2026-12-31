import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireAuth } from "@/server/auth/next";
import { can } from "@/server/authz/permissions";
import { NotFoundError } from "@/server/errors";
import { getCompetitor } from "@/server/services/competitors";
import { InlineAction } from "@/components/inline-action";
import { Alert, Card, CardHeader, PageHeader, Stat, StatGroup, formatDateTime } from "@/components/ui";
import { dateInTimeZone, shortDate } from "@/lib/ads/dates";
import { adLibraryUrl, COMPARE_DAYS, POST_KINDS } from "@/lib/competitors";
import { AGENCY_TIME_ZONE } from "@/lib/schedule-time";
import { closeCompetitorAdAction, deleteCompetitorAction, refreshCompetitorAction } from "../actions";
import { CompetitorAdForm, EditCompetitorForm } from "../forms";

export const metadata: Metadata = { title: "Concorrente" };

const n = (v: number | null | undefined) => (v === null || v === undefined ? "—" : v.toLocaleString("pt-BR"));
const day = (iso: string) => shortDate(dateInTimeZone(new Date(iso), AGENCY_TIME_ZONE));

export default async function CompetitorPage({ params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAuth();
  const { id } = await params;
  const c = await getCompetitor(auth, id).catch((err: unknown) => {
    if (err instanceof NotFoundError) notFound();
    throw err;
  });
  const manage = can(auth.role, "competitors.manage");
  const today = dateInTimeZone(new Date(), AGENCY_TIME_ZONE);
  const external = "text-accent hover:underline";
  return (
    <>
      <PageHeader
        eyebrow={
          <Link href={`/concorrentes?cliente=${c.clientId}`} className="hover:text-fg">
            Concorrentes de {c.clientName}
          </Link>
        }
        title={c.name}
        description={
          <span className="flex flex-wrap gap-x-4">
            {c.instagram ? (
              <a href={`https://www.instagram.com/${c.instagram}/`} target="_blank" rel="noopener" className={external}>
                @{c.instagram}
              </a>
            ) : null}
            {c.website ? (
              <a href={c.website} target="_blank" rel="noopener noreferrer" className={external}>
                Site
              </a>
            ) : null}
            {c.syncedAt ? <span>Lido em {formatDateTime(c.syncedAt)}</span> : null}
          </span>
        }
        actions={
          manage && c.instagram ? (
            <InlineAction
              action={refreshCompetitorAction}
              fields={{ id: c.id }}
              label="Ler agora"
              pendingText="Lendo..."
              asButton
            />
          ) : null
        }
      />
      {c.syncError ? (
        <div className="mb-4">
          <Alert tone="warning" title="A última leitura falhou">
            {c.syncError}
          </Alert>
        </div>
      ) : null}
      <StatGroup>
        <Stat
          label="Seguidores"
          value={n(c.followers)}
          hint={
            c.followersChange === null ? undefined : `${c.followersChange > 0 ? "+" : ""}${n(c.followersChange)} no mês`
          }
        />
        <Stat label="Posts por semana" value={n(c.pace?.perWeek)} />
        <Stat
          label="Interações por post"
          value={n(c.pace?.averageInteractions)}
          hint={c.pace ? `${COMPARE_DAYS} dias` : undefined}
        />
      </StatGroup>
      <div className="mt-6 grid items-start gap-6 xl:grid-cols-2">
        <Card>
          <CardHeader title="Posts com mais resposta" description="Últimos 90 dias, por curtidas e comentários" />
          {c.topPosts.length ? (
            <ol className="divide-y divide-line">
              {c.topPosts.map((p) => (
                <li key={p.externalId} className="px-4 py-2.5 text-base">
                  <p className="break-words text-fg">
                    {p.permalink ? (
                      <a href={p.permalink} target="_blank" rel="noopener" className="hover:underline">
                        {p.excerpt || "Post sem legenda"}
                      </a>
                    ) : (
                      p.excerpt || "Post sem legenda"
                    )}
                  </p>
                  <p className="tabular mt-0.5 text-sm text-muted">
                    {[
                      POST_KINDS[p.kind] ?? "Post",
                      day(p.postedAt),
                      p.likes === null ? "curtidas escondidas" : `${n(p.likes)} curtidas`,
                      `${n(p.comments)} comentários`,
                    ].join(" · ")}
                  </p>
                </li>
              ))}
            </ol>
          ) : (
            <p className="p-4 text-base text-muted">
              {c.instagram ? "Nenhum post lido ainda." : "Informe o Instagram para ler os posts."}
            </p>
          )}
        </Card>
        <Card>
          <CardHeader
            title="Anúncios"
            description="A Meta não entrega estes anúncios por integração no Brasil. Abra a Biblioteca e anote o que importa."
            actions={
              <a href={adLibraryUrl(c.name)} target="_blank" rel="noopener" className={external}>
                Abrir a Biblioteca de Anúncios
              </a>
            }
          />
          {c.ads.length ? (
            <ul className="divide-y divide-line">
              {c.ads.map((a) => (
                <li key={a.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-2.5">
                  <div className="min-w-0 text-base">
                    <p className={a.goneOn ? "break-words text-muted" : "break-words text-fg"}>
                      {a.url ? (
                        <a href={a.url} target="_blank" rel="noopener noreferrer" className="hover:underline">
                          {a.offer}
                        </a>
                      ) : (
                        a.offer
                      )}
                    </p>
                    <p className="text-sm text-muted">
                      Visto em {shortDate(a.seenOn)}
                      {a.goneOn ? `, fora do ar em ${shortDate(a.goneOn)}` : ""}
                    </p>
                  </div>
                  {manage ? (
                    <div className="flex gap-4">
                      {a.goneOn ? null : (
                        <InlineAction
                          action={closeCompetitorAdAction}
                          fields={{ adId: a.id, op: "saiu" }}
                          label="Saiu do ar"
                        />
                      )}
                      <InlineAction
                        action={closeCompetitorAdAction}
                        fields={{ adId: a.id, op: "remover" }}
                        label="Remover"
                        tone="danger"
                        confirmMessage="Remover este registro?"
                      />
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
          {manage ? (
            <div className={c.ads.length ? "border-t border-line" : ""}>
              <CompetitorAdForm id={c.id} today={today} />
            </div>
          ) : c.ads.length ? null : (
            <p className="p-4 text-base text-muted">Nenhum anúncio anotado.</p>
          )}
        </Card>
        {manage ? (
          <Card>
            <CardHeader
              title="Dados"
              actions={
                <InlineAction
                  action={deleteCompetitorAction}
                  fields={{ id: c.id }}
                  label="Excluir"
                  tone="danger"
                  confirmMessage={`Excluir ${c.name}, com os posts e anúncios guardados?`}
                />
              }
            />
            <EditCompetitorForm id={c.id} values={c} />
          </Card>
        ) : c.notes ? (
          <Card>
            <CardHeader title="Observações" />
            <p className="p-4 text-base whitespace-pre-line text-fg">{c.notes}</p>
          </Card>
        ) : null}
      </div>
    </>
  );
}
