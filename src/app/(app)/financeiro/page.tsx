import type { Metadata } from "next";
import Link from "next/link";
import { requireAuth } from "@/server/auth/next";
import { can } from "@/server/authz/permissions";
import { listClients } from "@/server/services/clients";
import { getFinanceMonth, type Charge } from "@/server/services/finance";
import { shiftMonth } from "@/server/services/editorial";
import { CopyButton } from "@/components/copy-button";
import { InlineAction } from "@/components/inline-action";
import {
  Card,
  CardHeader,
  Dot,
  EmptyState,
  LinkButton,
  PageHeader,
  Stat,
  StatGroup,
  Table,
  Td,
  Th,
  formatUsd,
} from "@/components/ui";
import { dateInTimeZone, shortDate } from "@/lib/ads/dates";
import { monthLabel } from "@/lib/content/editorial";
import { CHARGE_LABELS, CHARGE_TONES, formatBrl, marginPct } from "@/lib/finance";
import { AGENCY_TIME_ZONE } from "@/lib/schedule-time";
import { chargeAction, removeExpenseAction } from "./actions";
import { ChargeForm, ExpenseForm, PayForm, UsdRateForm } from "./forms";

export const metadata: Metadata = { title: "Financeiro" };

const br = (d: string) => d.split("-").reverse().join("/");
const reminder = (c: Charge) =>
  `Olá! ${c.state === "vencida" ? "Consta em aberto" : "Lembrando"}: ${c.description}, ${formatBrl(c.amount)}, ${c.state === "vencida" ? "vencida em" : "com vencimento em"} ${br(c.dueOn)}. Se já pagou, pode desconsiderar.`;

function ChargeState({ charge: c }: { charge: Charge }) {
  return (
    <Dot tone={CHARGE_TONES[c.state]}>
      {CHARGE_LABELS[c.state]}
      {c.paidOn ? ` em ${shortDate(c.paidOn)}` : ""}
    </Dot>
  );
}

function ChargeActions({ charge: c, today }: { charge: Charge; today: string }) {
  if (c.state === "paga" || c.state === "cancelada")
    return <InlineAction action={chargeAction} fields={{ id: c.id, op: "reabrir" }} label="Desfazer" />;
  return (
    <>
      <PayForm id={c.id} today={today} label={`${c.clientName}, ${c.description}`} />
      <CopyButton text={reminder(c)} label="Copiar lembrete" />
      <InlineAction
        action={chargeAction}
        fields={{ id: c.id, op: "cancelar" }}
        label="Cancelar"
        tone="danger"
        confirmMessage={`Cancelar ${c.description} de ${c.clientName}? Ela sai das contas do mês.`}
      />
    </>
  );
}

function ChargeTable({ charges, today, manage }: { charges: Charge[]; today: string; manage: boolean }) {
  return (
    <>
      {/* Celular: valor e botões à vista, sem rolagem lateral. */}
      <ul className="divide-y divide-line md:hidden">
        {charges.map((c) => (
          <li key={c.id} className="p-4">
            <div className="flex items-baseline justify-between gap-4 text-base">
              <span className="min-w-0 font-medium wrap-anywhere text-fg">{c.clientName}</span>
              <span className="tabular whitespace-nowrap text-fg">{formatBrl(c.amount)}</span>
            </div>
            <p className="text-sm wrap-anywhere text-muted">
              {c.description}, {br(c.dueOn)}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
              <ChargeState charge={c} />
              {manage ? <ChargeActions charge={c} today={today} /> : null}
            </div>
          </li>
        ))}
      </ul>
      <div className="hidden md:block">
        <Table>
          <thead>
            <tr>
              <Th scope="col">Cliente</Th>
              <Th scope="col">Vencimento</Th>
              <Th scope="col">Situação</Th>
              <Th scope="col" className="text-right">
                Valor
              </Th>
              {manage ? (
                <Th scope="col">
                  <span className="sr-only">Ações</span>
                </Th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {charges.map((c) => (
              <tr key={c.id}>
                <Td className="min-w-44">
                  <span className="font-medium wrap-anywhere text-fg">{c.clientName}</span>
                  <span className="block text-sm wrap-anywhere text-muted">{c.description}</span>
                </Td>
                <Td className="tabular whitespace-nowrap">{br(c.dueOn)}</Td>
                <Td className="whitespace-nowrap">
                  <ChargeState charge={c} />
                </Td>
                <Td className="tabular text-right whitespace-nowrap">{formatBrl(c.amount)}</Td>
                {manage ? (
                  <Td>
                    <div className="flex items-center justify-end gap-3 whitespace-nowrap">
                      <ChargeActions charge={c} today={today} />
                    </div>
                  </Td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
    </>
  );
}

export default async function FinancePage({ searchParams }: { searchParams: Promise<{ mes?: string }> }) {
  const auth = await requireAuth();
  if (!can(auth.role, "finance.view"))
    return <EmptyState title="Acesso restrito" description="O financeiro fica visível para administradores." />;
  const { mes } = await searchParams;
  const today = dateInTimeZone(new Date(), AGENCY_TIME_ZONE);
  const current = today.slice(0, 7);
  // As mensalidades são criadas até o mês que vem; depois disso o mês pareceria vazio.
  const last = shiftMonth(current, 1);
  const wanted = mes && /^20\d{2}-(0[1-9]|1[0-2])$/.test(mes) ? mes : current;
  const month = wanted > last ? last : wanted;
  const [f, clients] = await Promise.all([getFinanceMonth(auth, month), listClients(auth)]);
  const manage = can(auth.role, "finance.manage");
  const active = clients.filter((c) => c.status !== "archived").map((c) => ({ id: c.id, name: c.name }));
  const t = f.totals;
  const cost = t.expenses + (t.aiBrl ?? 0);
  const margin = marginPct(t.revenue, cost);
  const href = (m: string) => (m === current ? "/financeiro" : `/financeiro?mes=${m}`);
  const general = f.expenses.filter((x) => !x.clientId).reduce((s, x) => s + x.amount, 0);
  return (
    <>
      <PageHeader
        title="Financeiro"
        description="Controle interno. O PRISMA não cobra o cliente nem recebe pagamento: marque aqui o que entrou."
        actions={
          <>
            <LinkButton href="/financeiro/propostas" variant="secondary">
              Propostas
            </LinkButton>
            <LinkButton href="/financeiro/contratos">Contratos</LinkButton>
          </>
        }
      />
      <nav aria-label="Mês" className="mb-5 flex items-center gap-4 text-base">
        <Link href={href(shiftMonth(month, -1))} className="text-accent hover:underline">
          Mês anterior
        </Link>
        <span className="font-semibold text-fg">{monthLabel(month)}</span>
        {month <= current ? (
          <Link href={href(shiftMonth(month, 1))} className="text-accent hover:underline">
            Próximo mês
          </Link>
        ) : null}
      </nav>
      <StatGroup className="lg:grid-cols-5">
        <Stat label="Cobrado no mês" value={formatBrl(t.revenue)} />
        <Stat label="Recebido" value={formatBrl(t.received)} />
        <Stat label="Falta receber" value={formatBrl(t.open)} />
        <Stat
          label="Vencido"
          value={formatBrl(t.overdue)}
          tone={t.overdue ? "danger" : undefined}
          hint={f.overdueBefore.length ? "inclui outros meses" : undefined}
        />
        <Stat
          label="Sobra do mês"
          value={formatBrl(t.revenue - cost)}
          hint={margin === null ? undefined : `${margin}% do que foi cobrado`}
        />
      </StatGroup>

      {f.overdueBefore.length ? (
        <Card className="mt-6">
          <CardHeader title="Vencidas de outros meses" />
          <ChargeTable charges={f.overdueBefore} today={today} manage={manage} />
        </Card>
      ) : null}

      <Card className="mt-6">
        <CardHeader title="Cobranças do mês" />
        {f.charges.length ? (
          <ChargeTable charges={f.charges} today={today} manage={manage} />
        ) : (
          <p className="p-4 text-base text-muted">
            Nenhuma cobrança neste mês.{" "}
            {month >= current ? (
              <>
                Cadastre a mensalidade de cada cliente em{" "}
                <Link href="/financeiro/contratos" className="text-accent underline underline-offset-4">
                  Contratos
                </Link>
                .
              </>
            ) : null}
          </p>
        )}
      </Card>

      <div className="mt-6 grid items-start gap-6 xl:grid-cols-2">
        <Card>
          <CardHeader title="Resultado por cliente" description="Antes das despesas gerais da agência" />
          {f.clients.length ? (
            <Table>
              <thead>
                <tr>
                  <Th scope="col">Cliente</Th>
                  <Th scope="col" className="text-right">
                    Cobrado
                  </Th>
                  <Th scope="col" className="text-right max-sm:hidden">
                    Despesas
                  </Th>
                  <Th scope="col" className="text-right max-sm:hidden">
                    IA
                  </Th>
                  <Th scope="col" className="text-right">
                    Sobra
                  </Th>
                </tr>
              </thead>
              <tbody>
                {f.clients.map((c) => {
                  const spent = c.expenses + (c.aiBrl ?? 0);
                  const pct = marginPct(c.revenue, spent);
                  const ai = c.aiBrl === null ? formatUsd(c.aiUsd, 2) : formatBrl(c.aiBrl);
                  return (
                    <tr key={c.clientId}>
                      <Td>
                        <Link href={`/clientes/${c.clientId}`} className="text-fg hover:underline">
                          {c.clientName}
                        </Link>
                        <span className="block text-sm text-muted sm:hidden">
                          Despesas {formatBrl(c.expenses)}, IA {ai}
                        </span>
                      </Td>
                      <Td className="tabular text-right whitespace-nowrap">{formatBrl(c.revenue)}</Td>
                      <Td className="tabular text-right whitespace-nowrap max-sm:hidden">{formatBrl(c.expenses)}</Td>
                      <Td className="tabular text-right whitespace-nowrap max-sm:hidden">{ai}</Td>
                      <Td className="tabular text-right whitespace-nowrap">
                        <span className={c.revenue - spent < 0 ? "text-danger" : "text-fg"}>
                          {formatBrl(c.revenue - spent)}
                        </span>
                        {pct === null ? null : <span className="block text-sm text-muted">{pct}%</span>}
                      </Td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          ) : (
            <p className="p-4 text-base text-muted">Nada cobrado nem gasto neste mês.</p>
          )}
          <div className="border-t border-line p-4">
            {f.usdBrl === null && t.aiUsd > 0 ? (
              <p className="mb-3 text-base text-muted">
                O custo de IA ({formatUsd(t.aiUsd, 2)}) está em dólar e fora da sobra até você informar a cotação.
              </p>
            ) : null}
            {manage ? <UsdRateForm key={f.usdBrl} value={f.usdBrl} /> : null}
          </div>
        </Card>

        <Card>
          <CardHeader
            title="Despesas do mês"
            description={`${formatBrl(t.expenses)}, sendo ${formatBrl(general)} da agência`}
          />
          {f.expenses.length ? (
            <ul className="divide-y divide-line">
              {f.expenses.map((x) => (
                <li key={x.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-2.5">
                  <span className="min-w-0 text-base">
                    <span className="wrap-anywhere text-fg">{x.description}</span>
                    <span className="block text-sm text-muted">
                      {x.clientName ?? "Agência"}
                      {x.monthly ? ", todo mês" : ""}
                    </span>
                  </span>
                  <span className="flex items-baseline gap-4">
                    <span className="tabular text-base text-fg">{formatBrl(x.amount)}</span>
                    {manage ? (
                      <InlineAction
                        action={removeExpenseAction}
                        fields={{ id: x.id, month }}
                        label="Remover"
                        tone="danger"
                        confirmMessage={
                          x.monthly && x.startsMonth < month
                            ? `Parar ${x.description} a partir deste mês? Os meses anteriores não mudam.`
                            : `Remover ${x.description}?`
                        }
                      />
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          {manage ? (
            <div className={f.expenses.length ? "border-t border-line" : ""}>
              <ExpenseForm key={month} clients={active} month={month} />
            </div>
          ) : null}
        </Card>
        {manage ? (
          <Card>
            <CardHeader title="Cobrança avulsa" description="Além da mensalidade: ensaio, evento, material impresso" />
            <ChargeForm key={month} clients={active} dueOn={month === current ? today : `${month}-10`} />
          </Card>
        ) : null}
      </div>
    </>
  );
}
