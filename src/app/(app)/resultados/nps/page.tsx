import Link from "next/link";
import type { Metadata } from "next";
import { requireAuth } from "@/server/auth/next";
import { can } from "@/server/authz/permissions";
import { listClients } from "@/server/services/clients";
import { getNpsResults, listNpsSurveys, NPS_KIND_LABELS } from "@/server/services/nps";
import { InlineAction } from "@/components/inline-action";
import { Termo } from "@/components/termo";
import {
  Button,
  Card,
  CardHeader,
  Dot,
  EmptyState,
  PageHeader,
  SectionTitle,
  Select,
  Stat,
  StatGroup,
  Table,
  Td,
  Th,
  formatDateTime,
  formatNumber,
  type Tone,
} from "@/components/ui";
import { formatMetric, interpretMetric } from "@/lib/metrics";
import { closeSurveyAction, deleteResponseAction } from "../actions";
import { ResultTabs } from "../tabs";
import { SurveyForm } from "./survey-form";

export const metadata: Metadata = { title: "Pesquisas de NPS" };

const group = (score: number): { label: string; tone: Tone } =>
  score >= 9
    ? { label: "Promotor", tone: "success" }
    : score >= 7
      ? { label: "Neutro", tone: "neutral" }
      : { label: "Detrator", tone: "danger" };

const num = "tabular text-right font-mono";

export default async function NpsPage({
  searchParams,
}: {
  searchParams: Promise<{ cliente?: string; pesquisa?: string }>;
}) {
  const auth = await requireAuth();
  const sp = await searchParams;
  const clients = await listClients(auth);
  const clientId = clients.some((c) => c.id === sp.cliente) ? sp.cliente : undefined;
  const surveys = await listNpsSurveys(auth, clientId);
  const survey = surveys.find((s) => s.id === sp.pesquisa);
  const r = await getNpsResults(auth, { clientId, surveyId: survey?.id });
  const manage = can(auth.role, "results.manage");
  const remove = can(auth.role, "leads.delete");
  const reading = interpretMetric("nps", r.nps.value);
  const base = `/resultados/nps${clientId ? `?cliente=${clientId}` : ""}`;
  return (
    <>
      <PageHeader title="Pesquisas de NPS" />
      <ResultTabs active="nps" />
      <form action="/resultados/nps" className="mb-4 flex max-w-md items-center gap-2">
        <Select name="cliente" defaultValue={clientId ?? ""} aria-label="Cliente">
          <option value="">Todos os clientes</option>
          {clients.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
        <Button type="submit" variant="secondary">
          Filtrar
        </Button>
      </form>
      {r.responses ? (
        <StatGroup className="mb-6">
          <Stat
            label="NPS"
            value={formatMetric("nps", r.nps.value)}
            hint={reading ? `${reading.text}${clientId || survey ? "" : " (todos os clientes juntos)"}` : undefined}
          />
          <Stat label="Promotores (9 e 10)" value={formatNumber(r.promoters)} />
          <Stat label="Neutros (7 e 8)" value={formatNumber(r.passives)} />
          <Stat label="Detratores (0 a 6)" value={formatNumber(r.detractors)} />
          <Stat label="Respostas" value={formatNumber(r.responses)} />
        </StatGroup>
      ) : null}
      <div className="flex flex-col gap-8">
        <section>
          <SectionTitle>Links</SectionTitle>
          {surveys.length === 0 ? (
            <EmptyState
              title="Nenhuma pesquisa"
              description="Crie um link e mande para quem compra do cliente responder de 0 a 10."
            />
          ) : (
            <Table>
              <thead>
                <tr>
                  <Th>Pesquisa</Th>
                  <Th>Cliente</Th>
                  <Th>Tipo</Th>
                  <Th>Situação</Th>
                  <Th className="text-right">Respostas</Th>
                  <Th className="text-right">
                    <Termo id="nps">NPS</Termo>
                  </Th>
                  <Th className="text-right">Vale até</Th>
                  <Th />
                </tr>
              </thead>
              <tbody>
                {surveys.map((s) => (
                  <tr key={s.id} className={s.id === survey?.id ? "bg-surface" : undefined}>
                    <Td>
                      <Link
                        href={`/resultados/nps?${clientId ? `cliente=${clientId}&` : ""}pesquisa=${s.id}#respostas`}
                        className="font-medium text-fg hover:underline"
                      >
                        {s.title}
                      </Link>
                    </Td>
                    <Td>{s.clientName}</Td>
                    <Td className="whitespace-nowrap text-muted">{NPS_KIND_LABELS[s.kind]}</Td>
                    <Td>
                      <Dot tone={s.open ? "success" : "neutral"}>{s.open ? "Aberta" : "Encerrada"}</Dot>
                    </Td>
                    <Td className={num}>{formatNumber(s.responses)}</Td>
                    <Td className={num}>
                      <span title={s.nps.reason ?? undefined}>{formatMetric("nps", s.nps.value)}</span>
                    </Td>
                    <Td className={`${num} whitespace-nowrap text-muted`}>{formatDateTime(s.expiresAt)}</Td>
                    <Td className="text-right">
                      {manage && s.open ? (
                        <InlineAction
                          action={closeSurveyAction}
                          fields={{ surveyId: s.id }}
                          label="Encerrar"
                          confirmMessage="Encerrar este link? Ninguém mais consegue responder. As respostas continuam aqui."
                        />
                      ) : null}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </section>
        {r.answers.length ? (
          <section id="respostas">
            <SectionTitle
              aside={
                survey ? (
                  <Link href={base} className="hover:text-fg hover:underline">
                    Ver todas
                  </Link>
                ) : undefined
              }
            >
              Respostas{survey ? ` de ${survey.title}` : ""}
            </SectionTitle>
            <Table>
              <thead>
                <tr>
                  <Th className="text-right">Nota</Th>
                  <Th>Grupo</Th>
                  <Th>Comentário</Th>
                  <Th>Cliente</Th>
                  <Th className="text-right">Quando</Th>
                  {remove ? <Th /> : null}
                </tr>
              </thead>
              <tbody>
                {r.answers.map((a) => (
                  <tr key={a.id}>
                    <Td className={num}>{a.score}</Td>
                    <Td>
                      <Dot tone={group(a.score).tone}>{group(a.score).label}</Dot>
                    </Td>
                    <Td className="min-w-64 whitespace-pre-line">
                      {a.comment || <span className="text-faint">Sem comentário</span>}
                    </Td>
                    <Td className="whitespace-nowrap">{a.clientName}</Td>
                    <Td className={`${num} whitespace-nowrap text-muted`}>{formatDateTime(a.createdAt)}</Td>
                    {remove ? (
                      <Td className="text-right">
                        <InlineAction
                          action={deleteResponseAction}
                          fields={{ responseId: a.id }}
                          label="Excluir"
                          tone="danger"
                          confirmMessage="Excluir esta resposta? Ela sai da conta do NPS. Não dá para desfazer."
                        />
                      </Td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </Table>
          </section>
        ) : null}
        {manage ? (
          <Card>
            <CardHeader title="Nova pesquisa" />
            <SurveyForm clients={clients.map((c) => ({ id: c.id, name: c.name }))} clientId={clientId ?? ""} />
          </Card>
        ) : null}
      </div>
    </>
  );
}
