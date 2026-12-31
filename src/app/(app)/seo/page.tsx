import Link from "next/link";
import type { Metadata } from "next";
import { requireAuth } from "@/server/auth/next";
import { can } from "@/server/authz/permissions";
import { listClients } from "@/server/services/clients";
import { listAvailableSites, seoConnectionState, type SeoConnectionState } from "@/server/services/seo-connections";
import { listSeo, type SeoSummary } from "@/server/services/seo";
import { Termo } from "@/components/termo";
import {
  Badge,
  Dot,
  EmptyState,
  LinkButton,
  PageHeader,
  SectionTitle,
  Table,
  Td,
  Th,
  formatRelative,
} from "@/components/ui";
import { shortDate } from "@/lib/ads/dates";
import { ctrOf, formatPercent, siteName } from "@/lib/seo/opportunities";
import { Change, count, NUMBER, Position } from "./format";
import { LinkSiteForm } from "./link-form";

export const metadata: Metadata = { title: "SEO" };

function nextStep(state: SeoConnectionState, admin: boolean): string {
  if (!admin) return "Peça para a administração conectar o Search Console em Integrações.";
  if (state.needsReconnect) return "A conexão com o Search Console caiu. Conecte de novo em Integrações.";
  return "Conecte o Google Search Console da agência em Integrações.";
}

function Row({ s }: { s: SeoSummary }) {
  return (
    <tr className="hover:bg-surface">
      <Td className="min-w-48">
        <Link href={`/seo/${s.site.clientId}`} className="font-medium text-fg hover:underline">
          {s.clientName}
        </Link>
        <span className="block text-sm break-all text-muted">{s.site.name}</span>
      </Td>
      {s.window ? (
        <>
          <Td className={NUMBER}>{count(s.now.clicks)}</Td>
          <Td className={NUMBER}>
            <Change now={s.now.clicks} before={s.before.clicks} />
          </Td>
          <Td className={NUMBER}>{count(s.now.impressions)}</Td>
          <Td className={NUMBER}>{formatPercent(ctrOf(s.now))}</Td>
          <Td className={NUMBER}>
            <Position now={s.now.position} before={s.before.position} />
          </Td>
          <Td className={NUMBER}>{s.ai ? count(s.ai.now.impressions) : "—"}</Td>
        </>
      ) : (
        <td colSpan={6} className="h-[34px] border-b border-line px-2.5 py-1.5 text-muted">
          {s.site.syncStatus === "ok"
            ? "O Google ainda não tem números deste site."
            : s.site.syncStatus === "pending"
              ? "Lendo os números..."
              : s.site.lastError}
        </td>
      )}
      <Td className="text-right whitespace-nowrap text-muted">
        {s.site.syncStatus === "error" ? <Dot tone="danger">Parado</Dot> : formatRelative(s.site.lastSyncedAt)}
      </Td>
    </tr>
  );
}

export default async function SeoPage() {
  const auth = await requireAuth();
  const manage = can(auth.role, "seo.manage");
  const admin = can(auth.role, "seo.connect");
  const [sites, state, clients, available] = await Promise.all([
    listSeo(auth),
    seoConnectionState(auth),
    manage ? listClients(auth) : [],
    manage ? listAvailableSites(auth) : [],
  ]);
  const free = clients.filter((c) => c.status !== "archived" && !sites.some((s) => s.site.clientId === c.id));
  const window = sites.find((s) => s.window)?.window;
  return (
    <>
      <PageHeader title="SEO" />
      {sites.length ? (
        <section className="mb-9">
          <Table>
            <thead>
              <tr>
                <Th scope="col">Cliente</Th>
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
                  <Termo id="ctr">CTR</Termo>
                </Th>
                <Th scope="col" className="text-right">
                  Posição
                </Th>
                <Th scope="col" className="text-right">
                  Nas respostas por IA
                </Th>
                <Th scope="col" className="text-right">
                  Atualizado
                </Th>
              </tr>
            </thead>
            <tbody>
              {sites.map((s) => (
                <Row key={s.site.id} s={s} />
              ))}
            </tbody>
          </Table>
          <p className="mt-3 flex flex-wrap items-center gap-2 text-sm text-muted">
            {window
              ? `Busca do Google, sem anúncios. 28 dias até o último dia fechado de cada site (${shortDate(window.since)} a ${shortDate(window.until)}), comparados com os 28 anteriores.`
              : null}
            {sites.some((s) => s.site.isDemo) ? <Badge>Dados de demonstração</Badge> : null}
          </p>
        </section>
      ) : (
        <EmptyState
          title="Nenhum site ligado."
          description={state.connected ? undefined : nextStep(state, admin)}
          action={
            !state.connected && admin ? (
              <LinkButton href="/integracoes#seo" size="sm" variant="secondary">
                Abrir Integrações
              </LinkButton>
            ) : undefined
          }
        />
      )}
      {sites.length && !state.connected ? (
        <p className="text-base text-muted">
          {nextStep(state, admin)}
          {admin ? (
            <>
              {" "}
              <Link href="/integracoes#seo" className="text-accent hover:underline">
                Abrir Integrações
              </Link>
            </>
          ) : null}
        </p>
      ) : null}
      {manage && state.connected ? (
        <section>
          <SectionTitle>Ligar site</SectionTitle>
          {available.length === 0 ? (
            <p className="text-base text-muted">
              Todos os sites da conexão já estão ligados. Para incluir outro, peça acesso a ele no Search Console e use
              Buscar sites em Integrações.
            </p>
          ) : free.length === 0 ? (
            <p className="text-base text-muted">Todos os clientes já têm um site ligado.</p>
          ) : (
            <LinkSiteForm
              clients={free.map((c) => ({ id: c.id, name: c.name }))}
              sites={available.map((s) => ({ url: s.siteUrl, name: siteName(s.siteUrl) }))}
            />
          )}
        </section>
      ) : null}
    </>
  );
}
