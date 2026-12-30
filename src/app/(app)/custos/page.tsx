import type { Metadata } from "next";
import Link from "next/link";
import { requireAuth } from "@/server/auth/next";
import { getCostSummary } from "@/server/services/costs";
import { can } from "@/server/authz/permissions";
import {
  Badge,
  Card,
  CardHeader,
  Dot,
  EmptyState,
  PageHeader,
  Stat,
  StatGroup,
  Table,
  Td,
  Th,
  formatDateTime,
  formatNumber,
  formatUsd,
} from "@/components/ui";
import { PriceForm } from "./price-form";
import { aiName } from "@/lib/ai-catalog";
import { plural } from "@/lib/text";
import { monthLabel } from "@/lib/content/editorial";

export const metadata: Metadata = { title: "Custos" };

const RUN_STATUS: Record<string, { label: string; tone: "success" | "info" | "danger" | "warning" }> = {
  succeeded: { label: "Concluída", tone: "success" },
  running: { label: "Em andamento", tone: "info" },
  failed: { label: "Falhou", tone: "danger" },
  refused: { label: "Recusada pela IA", tone: "warning" },
};

export default async function CostsPage() {
  const auth = await requireAuth();
  if (!can(auth.role, "costs.view"))
    return <EmptyState title="Acesso restrito" description="Custos ficam visíveis para administradores." />;
  const s = await getCostSummary(auth);
  return (
    <>
      <PageHeader
        title="Custos"
        description={`${monthLabel(s.month)} · consumo de IA pela tarifa cadastrada de cada modelo`}
      />
      <StatGroup className="lg:grid-cols-5">
        <Stat label="Custo no mês" value={formatUsd(s.totals.costUsd, 2)} />
        <Stat
          label="Execuções"
          value={s.totals.runs}
          hint={s.totals.failed ? `${s.totals.failed} sem sucesso` : undefined}
        />
        <Stat label="Tokens de entrada" value={formatNumber(s.totals.inputTokens)} />
        <Stat label="Tokens de saída" value={formatNumber(s.totals.outputTokens)} />
        <Stat
          label="Sem tarifa"
          value={s.totals.unpricedRuns}
          tone={s.totals.unpricedRuns ? "warning" : undefined}
          hint={
            [
              s.totals.unpricedEstimateUsd ? `≈ ${formatUsd(s.totals.unpricedEstimateUsd, 4)} estimado` : "",
              s.totals.demoRuns ? `${plural(s.totals.demoRuns, "demonstração", "demonstrações")} sem custo` : "",
            ]
              .filter(Boolean)
              .join(" · ") || undefined
          }
        />
      </StatGroup>
      <div className="mt-6 grid items-start gap-6 xl:grid-cols-2">
        <Card>
          <CardHeader title="Por cliente" description="O teto mensal é definido na página do cliente" />
          <Table>
            <thead>
              <tr>
                <Th>Cliente</Th>
                <Th className="text-right">Execuções</Th>
                <Th className="text-right">Custo</Th>
                <Th className="text-right">Teto</Th>
              </tr>
            </thead>
            <tbody>
              {s.byClient.map((c) => {
                const pct = c.limitUsd ? (c.budgetSpendUsd / c.limitUsd) * 100 : null;
                return (
                  <tr key={c.clientId}>
                    <Td>
                      <Link href={`/clientes/${c.clientId}`} className="text-fg underline-offset-4 hover:underline">
                        {c.clientName}
                      </Link>
                    </Td>
                    <Td className="text-right">{c.runs}</Td>
                    <Td className="tabular text-right text-sm">
                      {formatUsd(c.costUsd, 4)}
                      {c.budgetSpendUsd > c.costUsd ? (
                        <span className="block text-xs text-warn">
                          + {formatUsd(c.budgetSpendUsd - c.costUsd, 4)} estimado
                        </span>
                      ) : null}
                    </Td>
                    <Td className="text-right">
                      {c.limitUsd === null ? (
                        <span className="text-muted">sem teto</span>
                      ) : (
                        <span className={pct !== null && c.alertPct !== null && pct >= c.alertPct ? "text-warn" : ""}>
                          {formatUsd(c.limitUsd)} ({pct?.toFixed(0)}%){c.hardStop ? "" : " · só alerta"}
                        </span>
                      )}
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        </Card>
        <Card>
          <CardHeader title="Por IA" />
          <Table>
            <thead>
              <tr>
                <Th>IA</Th>
                <Th className="text-right">Execuções</Th>
                <Th className="text-right">Tokens (entrada/saída)</Th>
                <Th className="text-right">Custo</Th>
              </tr>
            </thead>
            <tbody>
              {s.byAi.length === 0 ? (
                <tr>
                  <Td className="text-muted">Sem execuções no mês.</Td>
                </tr>
              ) : (
                s.byAi.map((a) => (
                  <tr key={a.provider}>
                    <Td>{aiName(a.provider)}</Td>
                    <Td className="text-right">
                      {a.runs}
                      {a.failed ? <span className="text-muted"> ({a.failed} sem sucesso)</span> : null}
                    </Td>
                    <Td className="tabular text-right text-sm whitespace-nowrap">
                      {formatNumber(a.inputTokens)} / {formatNumber(a.outputTokens)}
                    </Td>
                    <Td className="tabular text-right text-sm">
                      {formatUsd(a.costUsd, 4)}
                      {a.estimatedUsd ? (
                        <span className="block text-xs text-warn">+ {formatUsd(a.estimatedUsd, 4)} estimado</span>
                      ) : null}
                    </Td>
                  </tr>
                ))
              )}
            </tbody>
          </Table>
        </Card>
        <Card>
          <CardHeader title="Por skill" />
          <Table>
            <thead>
              <tr>
                <Th>Skill</Th>
                <Th className="text-right">Execuções</Th>
                <Th className="text-right">Custo</Th>
                <Th className="text-right">Duração média</Th>
              </tr>
            </thead>
            <tbody>
              {s.bySkill.length === 0 ? (
                <tr>
                  <Td className="text-muted">Sem execuções no mês.</Td>
                </tr>
              ) : (
                s.bySkill.map((k) => (
                  <tr key={k.skillId}>
                    <Td>
                      <div>{k.skillName}</div>
                      <div className="font-mono text-xs text-muted">{k.skillId}</div>
                    </Td>
                    <Td className="text-right">{k.runs}</Td>
                    <Td className="tabular text-right text-sm">{formatUsd(k.costUsd, 4)}</Td>
                    <Td className="text-right">
                      {k.avgDurationMs
                        ? `${(k.avgDurationMs / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} s`
                        : "—"}
                    </Td>
                  </tr>
                ))
              )}
            </tbody>
          </Table>
        </Card>
      </div>
      <Card className="mt-6">
        <CardHeader title="Execuções recentes" />
        <Table>
          <thead>
            <tr>
              <Th>Data</Th>
              <Th>Cliente</Th>
              <Th>Skill</Th>
              <Th>Modelo</Th>
              <Th>Status</Th>
              <Th className="text-right">Tokens (entrada/saída)</Th>
              <Th className="text-right">Custo</Th>
            </tr>
          </thead>
          <tbody>
            {s.recent.map((r) => (
              <tr key={r.id}>
                <Td className="tabular text-sm whitespace-nowrap text-muted">{formatDateTime(r.createdAt)}</Td>
                <Td>{r.clientName ?? "—"}</Td>
                <Td className="text-sm">
                  <span title={r.skillId}>{r.skillName}</span>
                </Td>
                <Td className="tabular text-sm whitespace-nowrap text-muted">{r.model}</Td>
                <Td>
                  <span className="inline-flex items-center gap-2">
                    <Dot tone={RUN_STATUS[r.status]?.tone ?? "danger"} title={r.errorMessage ?? undefined}>
                      {RUN_STATUS[r.status]?.label ?? r.status}
                    </Dot>
                    {r.isDemo ? <Badge tone="warning">demo</Badge> : null}
                    {r.isFallback ? <Badge title="A IA principal falhou e a reserva atendeu">reserva</Badge> : null}
                  </span>
                </Td>
                <Td className="tabular text-right text-sm whitespace-nowrap">
                  {formatNumber(r.inputTokens)} / {formatNumber(r.outputTokens)}
                </Td>
                <Td className="tabular text-right text-sm whitespace-nowrap">
                  {r.isDemo ? (
                    "—"
                  ) : r.costUsd === null ? (
                    <span className="text-warn">
                      sem tarifa{r.estimatedCostUsd !== null ? ` (≈ ${formatUsd(r.estimatedCostUsd, 4)})` : ""}
                    </span>
                  ) : (
                    formatUsd(r.costUsd, 4)
                  )}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Card>
      <Card className="mt-6">
        <CardHeader title="Tarifas" description="Vale a mais recente de cada modelo que já começou" />
        <Table>
          <thead>
            <tr>
              <Th>IA / modelo</Th>
              <Th className="text-right">Entrada</Th>
              <Th className="text-right">Saída</Th>
              <Th className="text-right">Cache (leitura/escrita)</Th>
              <Th>Vigência</Th>
              <Th>Fonte</Th>
            </tr>
          </thead>
          <tbody>
            {s.prices.map((p) => (
              <tr key={p.id}>
                <Td className="whitespace-nowrap">
                  <span className="text-muted">{aiName(p.provider)} /</span>{" "}
                  <span className="tabular text-sm text-fg">{p.model}</span>
                </Td>
                <Td className="tabular text-right text-sm whitespace-nowrap">{formatUsd(Number(p.input))}</Td>
                <Td className="tabular text-right text-sm whitespace-nowrap">{formatUsd(Number(p.output))}</Td>
                <Td className="tabular text-right text-sm whitespace-nowrap">
                  {p.cacheRead ? formatUsd(Number(p.cacheRead)) : "—"} /{" "}
                  {p.cacheWrite ? formatUsd(Number(p.cacheWrite)) : "—"}
                </Td>
                <Td className="tabular text-sm whitespace-nowrap text-muted">{formatDateTime(p.effectiveFrom)}</Td>
                <Td className="max-w-md min-w-[260px] text-sm leading-relaxed text-muted">
                  <span className="line-clamp-2" title={p.source}>
                    {p.source}
                  </span>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
        {can(auth.role, "costs.manage") ? <PriceForm /> : null}
      </Card>
    </>
  );
}
