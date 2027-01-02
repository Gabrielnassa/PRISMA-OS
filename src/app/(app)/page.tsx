import Link from "next/link";
import type { Metadata } from "next";
import { requireAuth } from "@/server/auth/next";
import {
  DASHBOARD_PERIODS,
  DASHBOARD_PERIOD_LABELS,
  getDashboard,
  type DashboardPeriod,
} from "@/server/services/dashboard";
import { CHANNELS, CHANNEL_LABELS, type Channel } from "@/lib/content/document";
import { listClients } from "@/server/services/clients";
import { providerStatus } from "@/server/ai/gateway";
import { can } from "@/server/authz/permissions";
import { CONTENT_STATUSES, STATUS_LABELS, type ContentStatus } from "@/lib/content/status";
import {
  Alert,
  Badge,
  Card,
  CardHeader,
  EmptyState,
  LinkButton,
  PageHeader,
  Select,
  Stat,
  StatGroup,
  Table,
  Td,
  Th,
  cx,
  formatDateTime,
  formatRelative,
  formatUsd,
} from "@/components/ui";
import { FilterForm } from "@/components/filter-form";
import { InlineAction } from "@/components/inline-action";
import { StepsCard } from "@/components/steps-card";
import { firstSteps } from "@/server/services/first-steps";
import { hideFirstStepsAction } from "./actions";
import { NeedsYou } from "@/components/needs-you";
import { assessAll } from "@/server/services/consultant";
import { badFindings } from "@/server/services/digest";
import { StatusBadge } from "@/components/status";
import { MonthBoard } from "@/components/month-board";
import { myTasks } from "@/server/services/tasks";
import { listPublications } from "@/server/services/publications";
import { NETWORK_LABELS } from "@/server/services/social-accounts";
import { monthByClient } from "@/server/services/month";
import { currentMonth } from "@/server/services/editorial";
import { monthLabel } from "@/lib/content/editorial";
import { plural } from "@/lib/text";

export const metadata: Metadata = { title: "Início" };

const PIPELINE: ContentStatus[] = ["generating", "in_review", "awaiting_approval", "approved", "rejected", "failed"];
const PIPELINE_BAR: Partial<Record<ContentStatus, string>> = {
  generating: "bg-faint",
  in_review: "bg-faint",
  awaiting_approval: "bg-faint",
  approved: "bg-ok",
  rejected: "bg-warn",
  failed: "bg-danger",
};

/** Ex.: "Quarta-feira, 28 de outubro" (só a primeira letra maiúscula). */
function today(): string {
  const t = new Intl.DateTimeFormat("pt-BR", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "America/Sao_Paulo",
  }).format(new Date());
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** Se a data cai nos próximos `days` dias. */
function withinDays(iso: string, days: number): boolean {
  return new Date(iso).getTime() < Date.now() + days * 86_400_000;
}

const oneOf = <T extends string>(list: readonly T[], v: string | undefined): T | undefined =>
  (list as readonly string[]).includes(v ?? "") ? (v as T) : undefined;

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ cliente?: string; periodo?: string; canal?: string; status?: string }>;
}) {
  const auth = await requireAuth();
  const sp = await searchParams;
  const clients = await listClients(auth);
  const clientId = clients.some((c) => c.id === sp.cliente) ? sp.cliente : undefined;
  const period: DashboardPeriod = oneOf(DASHBOARD_PERIODS, sp.periodo) ?? "month";
  const channel = oneOf<Channel>(CHANNELS, sp.canal);
  const status = oneOf<ContentStatus>(CONTENT_STATUSES, sp.status);
  const month = currentMonth();
  const [steps, assessments, data, months, tasks, upcoming, failedPubs] = await Promise.all([
    firstSteps(auth),
    assessAll(auth),
    getDashboard(auth, { clientId, period, channel, status }),
    monthByClient(auth, month),
    myTasks(auth),
    listPublications(auth, { clientId, status: "scheduled", limit: 50 }),
    listPublications(auth, { clientId, status: "failed", limit: 50 }),
  ]);
  const weekAhead = upcoming.filter((p) => withinDays(p.scheduledAt, 7)).slice(0, 8);
  const periodLabel = DASHBOARD_PERIOD_LABELS[period].toLowerCase();
  const provider = await providerStatus(auth.organizationId);

  return (
    <>
      <PageHeader
        eyebrow={today()}
        title="Visão geral"
        actions={can(auth.role, "content.create") ? <LinkButton href="/criar">Criar conteúdo</LinkButton> : null}
      />

      {!provider.configured && !steps ? (
        <div className="mb-8">
          <Alert tone="warning" title="IA não conectada">
            {can(auth.role, "integrations.manage") ? (
              <>
                Conecte uma chave em{" "}
                <Link href="/integracoes" className="underline">
                  Integrações
                </Link>{" "}
                para gerar textos.
              </>
            ) : (
              "Para gerar textos, a administração precisa conectar uma."
            )}{" "}
            Até lá, as peças podem ser montadas manualmente.
          </Alert>
        </div>
      ) : provider.isDemo ? (
        <div className="mb-8">
          <Alert tone="warning" title="Modo de demonstração">
            Os textos são montados a partir do briefing, sem IA, e ficam marcados como demonstração.
          </Alert>
        </div>
      ) : null}

      {steps ? (
        <StepsCard
          steps={steps}
          className="mb-10"
          actions={<InlineAction action={hideFirstStepsAction} fields={{}} label="Esconder" />}
        />
      ) : null}

      {clients.length === 0 ? (
        steps ? null : (
          <EmptyState
            title="Nenhum cliente ainda"
            description={
              can(auth.role, "client.create")
                ? "Cadastre o primeiro cliente para começar."
                : "Peça à administração para liberar um cliente para você."
            }
            action={
              can(auth.role, "client.create") ? <LinkButton href="/clientes">Cadastrar cliente</LinkButton> : undefined
            }
          />
        )
      ) : (
        <>
          <NeedsYou items={badFindings(assessments).filter((a) => !clientId || a.client.clientId === clientId)} />
          <FilterForm
            className="mb-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-[260px_160px_170px_190px]"
            action="/"
            label="Filtros do dashboard"
          >
            <Select name="cliente" defaultValue={clientId ?? ""} aria-label="Cliente">
              <option value="">Todos os clientes</option>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
            <Select name="periodo" defaultValue={period} aria-label="Período">
              {DASHBOARD_PERIODS.map((p) => (
                <option key={p} value={p}>
                  {DASHBOARD_PERIOD_LABELS[p]}
                </option>
              ))}
            </Select>
            <Select name="canal" defaultValue={channel ?? ""} aria-label="Canal">
              <option value="">Todos os canais</option>
              {CHANNELS.map((c) => (
                <option key={c} value={c}>
                  {CHANNEL_LABELS[c]}
                </option>
              ))}
            </Select>
            <Select name="status" defaultValue={status ?? ""} aria-label="Status">
              <option value="">Todos os status</option>
              {CONTENT_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {STATUS_LABELS[st]}
                </option>
              ))}
            </Select>
          </FilterForm>
          <StatGroup className="md:grid-cols-3 xl:grid-cols-6">
            <Stat
              label="Clientes ativos"
              value={data.clients.active}
              hint={data.clients.total !== data.clients.active ? `${data.clients.total} no total` : undefined}
            />
            <Stat label="Produzidos" value={data.producedInPeriod} hint={DASHBOARD_PERIOD_LABELS[period]} />
            <Stat label="Aprovados" value={data.approvedInPeriod} hint={DASHBOARD_PERIOD_LABELS[period]} />
            <Stat
              label="Aguardando aprovação"
              value={data.pendingApprovals}
              tone={data.pendingApprovals > 0 ? "warning" : undefined}
            />
            <Stat
              label="Falhas de geração"
              value={data.failedJobs}
              tone={data.failedJobs > 0 ? "danger" : undefined}
              hint={
                data.runningJobs
                  ? `${DASHBOARD_PERIOD_LABELS[period]} · ${data.runningJobs} em andamento`
                  : DASHBOARD_PERIOD_LABELS[period]
              }
            />
            {can(auth.role, "costs.view") ? (
              <Stat
                label="Consumo de IA"
                value={formatUsd(data.ai.costUsd)}
                hint={
                  data.ai.runs === 0
                    ? DASHBOARD_PERIOD_LABELS[period]
                    : `${DASHBOARD_PERIOD_LABELS[period]} · ${plural(data.ai.runs, "execução", "execuções")}${data.ai.unpriced ? ` · ${data.ai.unpriced} sem tarifa` : ""}`
                }
              />
            ) : null}
          </StatGroup>

          <div className="mt-6 grid items-start gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader title="Minhas tarefas" description={tasks.length ? undefined : "Nada com você agora"} />
              {tasks.length ? (
                <ul className="divide-y divide-line">
                  {tasks.map((t) => (
                    <li key={`${t.kind}-${t.contentId}`}>
                      <Link
                        href={`/conteudos/${t.contentId}`}
                        className="flex items-center gap-3 px-5 py-3 transition-colors hover:bg-surface/60"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-base font-medium text-fg">{t.title}</div>
                          <div className="mt-0.5 text-sm text-muted">
                            {t.clientName} · {t.kind === "approval" ? "aprovar" : STATUS_LABELS[t.status].toLowerCase()}
                          </div>
                        </div>
                        {t.dueDate ? (
                          <Badge tone={t.overdue ? "danger" : "neutral"}>
                            {t.overdue ? "Atrasada" : `até ${t.dueDate.slice(8, 10)}/${t.dueDate.slice(5, 7)}`}
                          </Badge>
                        ) : null}
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : null}
            </Card>
            <Card>
              <CardHeader
                title="Próximos 7 dias nas redes"
                actions={
                  failedPubs.length ? (
                    <Link href="/publicacoes?status=failed">
                      <Badge tone="danger">
                        {failedPubs.length === 1 ? "1 publicação falhou" : `${failedPubs.length} publicações falharam`}
                      </Badge>
                    </Link>
                  ) : (
                    <LinkButton href="/publicacoes" variant="ghost" size="sm">
                      Ver todas
                    </LinkButton>
                  )
                }
                description={weekAhead.length ? undefined : "Nada agendado"}
              />
              {weekAhead.length ? (
                <ul className="divide-y divide-line">
                  {weekAhead.map((p) => (
                    <li key={p.id} className="flex items-center gap-3 px-5 py-3 text-base">
                      <span className="tabular w-24 shrink-0 text-sm text-muted">{formatDateTime(p.scheduledAt)}</span>
                      <span className="min-w-0 flex-1 truncate text-fg">{p.contentTitle ?? p.title}</span>
                      <span className="shrink-0 text-sm text-muted">{NETWORK_LABELS[p.network]}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </Card>
          </div>

          <div className="mt-6">
            <MonthBoard
              rows={clientId ? months.filter((m) => m.clientId === clientId) : months}
              month={month}
              monthName={monthLabel(month)}
            />
          </div>

          <div className="mt-6 grid gap-6 xl:grid-cols-3">
            <Card className="xl:col-span-2">
              <CardHeader
                title="Atividade recente"
                actions={
                  <LinkButton href="/conteudos" variant="ghost" size="sm">
                    Ver todos
                  </LinkButton>
                }
              />
              {data.recent.length === 0 ? (
                <div className="p-5">
                  <EmptyState
                    title="Nenhuma peça ainda"
                    action={
                      can(auth.role, "content.create") ? (
                        <LinkButton href="/criar" size="sm">
                          Criar o primeiro
                        </LinkButton>
                      ) : undefined
                    }
                  />
                </div>
              ) : (
                <ul className="divide-y divide-line">
                  {data.recent.map((r) => (
                    <li key={r.id}>
                      <Link
                        href={`/conteudos/${r.id}`}
                        className="flex items-center gap-4 px-5 py-3 transition-colors hover:bg-surface/60"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-base font-medium text-fg">{r.title}</div>
                          <div className="mt-0.5 flex gap-2 text-sm text-muted">
                            <span className="truncate">{r.clientName}</span>
                            <span className="shrink-0 text-sm text-muted" title={formatDateTime(r.updatedAt)}>
                              {formatRelative(r.updatedAt)}
                            </span>
                          </div>
                        </div>
                        <StatusBadge status={r.status} />
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            <Card>
              <CardHeader title="Produção" />
              <ul className="space-y-4 p-5">
                {PIPELINE.map((s) => {
                  const n = data.contentByStatus[s] ?? 0;
                  const total = Math.max(1, ...PIPELINE.map((p) => data.contentByStatus[p] ?? 0));
                  return (
                    <li key={s}>
                      <Link
                        href={`/conteudos?status=${s}${clientId ? `&cliente=${clientId}` : ""}`}
                        className={cx("group block", status && status !== s && "opacity-50")}
                      >
                        <div className="mb-1.5 flex items-baseline justify-between text-base">
                          <span className="text-muted group-hover:text-fg">{STATUS_LABELS[s]}</span>
                          <span className="tabular text-sm text-fg">{n}</span>
                        </div>
                        <div className="h-[3px] rounded-sm bg-surface-2">
                          <div
                            className={cx("h-[3px] rounded-sm", n > 0 ? PIPELINE_BAR[s] : "")}
                            style={{ width: `${(n / total) * 100}%` }}
                          />
                        </div>
                      </Link>
                    </li>
                  );
                })}
              </ul>
              <div className="border-t border-line px-5 py-3.5 text-sm text-muted">
                Tempo médio até a aprovação ({periodLabel}):{" "}
                <span className="font-medium text-fg">
                  {data.avgHoursToApproval === null
                    ? "sem dados"
                    : data.avgHoursToApproval < 48
                      ? `${data.avgHoursToApproval.toLocaleString("pt-BR", { maximumFractionDigits: 1 })} h`
                      : `${(data.avgHoursToApproval / 24).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} dias`}
                </span>
              </div>
            </Card>
          </div>

          <Card className="mt-6">
            <CardHeader title="Por cliente" description={DASHBOARD_PERIOD_LABELS[period]} />
            <Table>
              <thead>
                <tr>
                  <Th>Cliente</Th>
                  <Th className="text-right">Conteúdos</Th>
                  <Th className="text-right">Aguardando aprovação</Th>
                  <Th className="text-right">Aprovados</Th>
                  {can(auth.role, "costs.view") ? <Th className="text-right">Consumo de IA</Th> : null}
                </tr>
              </thead>
              <tbody>
                {data.perClient.map((c) => (
                  <tr key={c.clientId}>
                    <Td>
                      <Link
                        href={`/clientes/${c.clientId}`}
                        className="font-medium text-fg underline-offset-4 hover:underline"
                      >
                        {c.name}
                      </Link>
                    </Td>
                    <Td className="text-right">{c.contents}</Td>
                    <Td className="text-right">{c.pending}</Td>
                    <Td className="text-right">{c.approved}</Td>
                    {can(auth.role, "costs.view") ? (
                      <Td className="tabular text-right text-sm">{formatUsd(c.costUsd)}</Td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </Table>
          </Card>
        </>
      )}
    </>
  );
}
