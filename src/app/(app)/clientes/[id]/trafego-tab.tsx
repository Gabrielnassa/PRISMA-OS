import { AutoRefresh } from "@/components/ads/auto-refresh";
import { CampaignTable } from "@/components/ads/campaign-table";
import { SyncButton } from "@/components/ads/sync-button";
import { InlineAction } from "@/components/inline-action";
import {
  Alert,
  Dot,
  EmptyState,
  LinkButton,
  SectionTitle,
  Stat,
  StatGroup,
  Table,
  Td,
  Th,
  cx,
  formatDateTime,
  formatRelative,
} from "@/components/ui";
import { cookies } from "next/headers";
import Link from "next/link";
import { COLUMNS_COOKIE, parseColumns } from "@/lib/ads/columns";
import { formatMoney, formatPercent } from "@/lib/ads/format";
import { capitalize, PLATFORM_INFO } from "@/lib/ads/platforms";
import type { Pacing } from "@/lib/ads/pacing";
import { costLabel, RESULT_LABELS } from "@/lib/ads/results";
import type { AuthContext } from "@/server/auth/types";
import { can } from "@/server/authz/permissions";
import { getAdGoals, getAdPacing, listAdAccounts, type AdAccount } from "@/server/services/ads-accounts";
import { listCampaigns } from "@/server/services/ads-campaigns";
import { adsConnectionState, listAvailableAccounts, nextConnectionStep } from "@/server/services/ads-connections";
import { unlinkAdAccountAction } from "./trafego-actions";
import { GoalsForm, LinkAccountForm } from "./trafego-forms";

/** Aba Tráfego do cliente: contas de anúncios, campanhas, verba do mês e meta. */
export async function TrafficTab({
  auth,
  clientId,
  archived,
}: {
  auth: AuthContext;
  clientId: string;
  archived: boolean;
}) {
  const canManage = can(auth.role, "ads.manage") && !archived;
  const [accounts, connection, available, goals, pacing, campaigns, store] = await Promise.all([
    listAdAccounts(auth, clientId),
    adsConnectionState(auth),
    canManage ? listAvailableAccounts(auth) : [],
    getAdGoals(auth, clientId),
    getAdPacing(auth, clientId),
    listCampaigns(auth, { clientId }),
    cookies(),
  ]);
  const reading = accounts.some(isReading);
  const linkForm = available.length ? (
    <LinkAccountForm
      clientId={clientId}
      accounts={available.map((a) => ({
        value: `${a.platform}:${a.externalId}`,
        label: [
          PLATFORM_INFO[a.platform].name,
          a.name,
          a.business && a.business !== a.name ? a.business : null,
          a.externalId,
          a.currency,
        ]
          .filter(Boolean)
          .join(" · "),
      }))}
    />
  ) : null;

  if (accounts.length === 0) {
    if (!canManage)
      return (
        <EmptyState
          title="Nenhuma conta de anúncios ligada a este cliente."
          description={archived ? "Cliente arquivado." : "Peça para a equipe ligar a conta aqui."}
        />
      );
    if (!connection.connected)
      return (
        <EmptyState
          title="Nenhuma plataforma de anúncios conectada."
          description={nextConnectionStep(auth, connection)}
          action={
            can(auth.role, "ads.connect") ? (
              <LinkButton href="/integracoes#campanhas">Conectar em Integrações</LinkButton>
            ) : undefined
          }
        />
      );
    return (
      <section>
        <SectionTitle>Ligue a conta de anúncios deste cliente</SectionTitle>
        {linkForm ?? (
          <EmptyState
            title="Nenhuma conta livre na conexão."
            description="Dê acesso à conta na plataforma (Meta, Google Ads ou TikTok Ads) e use Buscar contas em Integrações."
          />
        )}
        <p className="mt-3 text-sm text-muted">
          O PRISMA só lê: campanhas, números e criativos. Nada é alterado na plataforma.
        </p>
      </section>
    );
  }

  return (
    <div className="flex flex-col gap-10">
      {reading ? <AutoRefresh /> : null}
      <section>
        <SectionTitle
          aside={
            <Link href={`/campanhas?cliente=${clientId}`} className="hover:text-fg">
              Abrir em Campanhas
            </Link>
          }
        >
          Campanhas dos últimos 7 dias
        </SectionTitle>
        {campaigns.length ? (
          <CampaignTable
            rows={campaigns.slice(0, 20)}
            columns={parseColumns(store.get(COLUMNS_COOKIE)?.value).filter((c) => c !== "atualizado")}
            showClient={false}
          />
        ) : (
          <EmptyState
            title={reading ? "Lendo as campanhas." : "Nenhuma campanha ativa ou com gasto nos últimos 7 dias."}
            description={reading ? "Costuma levar alguns minutos; esta tela se atualiza sozinha." : undefined}
          />
        )}
      </section>

      <section>
        <SectionTitle>Verba do mês</SectionTitle>
        {pacing && goals ? (
          <PacingLine pacing={pacing} currency={goals.currency} />
        ) : (
          <EmptyState
            title={
              goals?.monthlyBudget
                ? `Nenhuma conta deste cliente usa ${goals.currency}, a moeda da meta.`
                : "Sem verba definida."
            }
            description={canManage ? "Preencha a verba do mês na meta, logo abaixo." : undefined}
          />
        )}
      </section>

      <section>
        <SectionTitle>Meta</SectionTitle>
        {canManage ? (
          <>
            {!goals ? (
              <p className="mb-4 text-base text-muted">
                Sem meta, cada campanha é comparada com o histórico da própria conta. Com a meta, o veredito passa a
                valer pelo que o cliente combinou.
              </p>
            ) : null}
            <GoalsForm
              key={goals?.updatedAt ?? "nova"}
              clientId={clientId}
              currencies={[...new Set(accounts.map((a) => a.currency))]}
              initial={goals}
            />
          </>
        ) : goals ? (
          <StatGroup>
            <Stat label="Resultado" value={RESULT_LABELS[goals.resultType].many} />
            <Stat
              label={`${costLabel(goals.resultType)} desejado`}
              value={formatMoney(goals.targetCostPerResult, goals.currency)}
            />
            <Stat label="Verba do mês" value={formatMoney(goals.monthlyBudget, goals.currency)} />
          </StatGroup>
        ) : (
          <EmptyState title="Sem meta definida." description="As campanhas são comparadas com o histórico da conta." />
        )}
      </section>

      <section>
        <SectionTitle>Contas de anúncios</SectionTitle>
        <Table>
          <thead>
            <tr>
              <Th scope="col">Conta</Th>
              <Th scope="col">Situação</Th>
              <Th scope="col">Moeda</Th>
              <Th scope="col" className="text-right">
                Atualizado
              </Th>
              {canManage ? (
                <Th scope="col" className="relative">
                  <span className="sr-only">Ações</span>
                </Th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {accounts.map((a) => (
              <tr key={a.id} className="hover:bg-surface">
                <Td>
                  <span className="font-medium">{a.name || a.externalId}</span>{" "}
                  <span className="text-muted">{PLATFORM_INFO[a.platform].name}</span>{" "}
                  {a.isDemo ? null : <span className="tabular font-mono text-sm text-muted">{a.externalId}</span>}
                </Td>
                <Td>
                  <AccountStatus account={a} />
                </Td>
                <Td className="font-mono">{a.currency}</Td>
                <Td className="text-right whitespace-nowrap text-muted">
                  <span title={formatDateTime(a.lastSyncedAt)}>{formatRelative(a.lastSyncedAt)}</span>
                </Td>
                {canManage ? (
                  <Td>
                    <div className="flex items-center justify-end gap-3">
                      {a.connected && !isReading(a) ? <SyncButton accountId={a.id} /> : null}
                      <InlineAction
                        action={unlinkAdAccountAction}
                        fields={{ accountId: a.id }}
                        label="Desligar"
                        tone="danger"
                        confirmMessage={`Desligar ${a.name || a.externalId}? As campanhas, os números e os diagnósticos desta conta saem do PRISMA. ${capitalize(PLATFORM_INFO[a.platform].in)} nada muda.`}
                      />
                    </div>
                  </Td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </Table>
        {accounts
          .filter((a) => !a.isDemo && (a.lastError || !a.connected))
          .map((a) => (
            <Alert key={a.id} tone="danger" title={a.name || a.externalId}>
              {a.connected
                ? a.lastError
                : `A conexão com ${PLATFORM_INFO[a.platform].the} caiu. Conecte de novo em Integrações.`}
            </Alert>
          ))}
        {linkForm ? (
          <details className="mt-4">
            <summary className="cursor-pointer text-base text-accent hover:underline">Ligar outra conta</summary>
            <div className="mt-3">{linkForm}</div>
          </details>
        ) : null}
      </section>
    </div>
  );
}

const isReading = (a: AdAccount) => a.connected && (a.syncStatus === "pending" || a.syncStatus === "syncing");

function AccountStatus({ account: a }: { account: AdAccount }) {
  if (a.isDemo) return <Dot>Dados de demonstração</Dot>;
  if (!a.connected) return <Dot tone="danger">Reconectar</Dot>;
  if (a.syncStatus === "error") return <Dot tone="danger">Falhou</Dot>;
  if (isReading(a)) return <Dot>{a.lastSyncedAt ? "Atualizando" : "Primeira leitura"}</Dot>;
  return <Dot tone="success">Em dia</Dot>;
}

const PACING = {
  over: { tone: "warning", label: "Vai passar da verba" },
  under: { tone: "warning", label: "Vai sobrar verba" },
  ok: { tone: "success", label: "No ritmo" },
  no_data: { tone: "neutral", label: "O mês começou hoje" },
} as const;

function PacingLine({ pacing: p, currency }: { pacing: Pacing; currency: string }) {
  const money = (v: number | null) => formatMoney(v, currency);
  const pct = Math.min(100, (p.spent / p.monthlyBudget) * 100);
  const expected = Math.min(100, (p.expected / p.monthlyBudget) * 100);
  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <Dot tone={PACING[p.status].tone}>{PACING[p.status].label}</Dot>
        <span className="tabular font-mono text-fg">
          {money(p.spent)} <span className="text-muted">de {money(p.monthlyBudget)}</span>
        </span>
      </div>
      <div
        className="relative mt-2 h-1.5 rounded-sm bg-surface-2"
        role="img"
        aria-label={`Gasto ${formatPercent(pct)} da verba; o esperado até ontem era ${formatPercent(expected)}.`}
      >
        <div className={cx("h-1.5 rounded-sm", "bg-accent")} style={{ width: `${pct}%` }} />
        <span aria-hidden className="absolute -inset-y-1 w-px bg-fg" style={{ left: `${expected}%` }} />
      </div>
      <StatGroup className="mt-3">
        <Stat label="Esperado até ontem" value={money(p.expected)} />
        <Stat
          label="Projeção do mês"
          value={money(p.projected)}
          hint={p.projectedPct === null ? undefined : `${formatPercent(p.projectedPct)} da verba`}
        />
        <Stat label="Por dia para fechar no valor" value={money(p.dailyToTarget)} />
      </StatGroup>
    </div>
  );
}
