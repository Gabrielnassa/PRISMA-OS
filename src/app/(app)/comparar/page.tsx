import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAuth } from "@/server/auth/next";
import { can } from "@/server/authz/permissions";
import { NotFoundError } from "@/server/errors";
import { listClients } from "@/server/services/clients";
import { newRunKey } from "@/server/services/custom-skills";
import {
  COMPARE_TASKS,
  comparisonHistory,
  getComparison,
  listCompareOptions,
  type CandidateText,
  type CandidateView,
  type ComparisonView,
  type CompareOption,
  type TallyRow,
} from "@/server/services/ai-comparisons";
import { AI_IDS, AI_INFO, aiModelLabel } from "@/lib/ai-catalog";
import { OBJECTIVE_LABELS } from "@/lib/content/document";
import {
  Alert,
  Badge,
  Card,
  EmptyState,
  LinkButton,
  PageHeader,
  SectionTitle,
  Table,
  Td,
  Th,
  formatDateTime,
  formatUsd,
} from "@/components/ui";
import { CompareForm, VoteButton } from "./compare-forms";

export const metadata: Metadata = { title: "Comparar IAs" };

export default async function ComparePage({ searchParams }: { searchParams: Promise<{ c?: string }> }) {
  const auth = await requireAuth();
  const { c } = await searchParams;
  const header = (
    <PageHeader
      eyebrow={
        <Link href="/skills" className="hover:text-fg">
          Skills
        </Link>
      }
      title="Comparar IAs"
      description="O mesmo pedido em 2 ou 3 modelos, lado a lado e sem dizer quem é quem. Vote na melhor resposta para ver os nomes e o custo."
    />
  );
  if (!can(auth.role, "skills.run")) {
    return (
      <>
        {header}
        <EmptyState title="Acesso restrito" description="A comparação é para quem cria conteúdo." />
      </>
    );
  }
  const [comparison, { demo, options }, { tally, recent }, allClients] = await Promise.all([
    c
      ? getComparison(auth, c).catch((err) => {
          if (err instanceof NotFoundError) notFound();
          throw err;
        })
      : null,
    listCompareOptions(auth),
    comparisonHistory(auth),
    listClients(auth),
  ]);
  const clients = allClients.filter((x) => x.status !== "archived").map((x) => ({ id: x.id, name: x.name }));
  const canManage = can(auth.role, "integrations.manage");
  return (
    <>
      {header}
      {comparison ? <Result v={comparison} /> : null}

      <SectionTitle className={comparison ? "mt-10" : undefined}>Nova comparação</SectionTitle>
      {options.length < 2 ? (
        <EmptyState
          title={
            demo
              ? "Indisponível no modo de demonstração"
              : options.length
                ? `Só há um modelo conectado, o ${aiModelLabel(options[0]!.model)}`
                : "Nenhuma IA conectada"
          }
          description={
            demo
              ? "A comparação usa IAs de verdade."
              : options.length
                ? "Conecte outra IA para comparar."
                : "Conecte uma ou mais. Só com o Claude ou o ChatGPT já dá para comparar os modelos deles."
          }
          action={
            canManage ? (
              <LinkButton href="/integracoes" variant="secondary" size="sm">
                Abrir Integrações
              </LinkButton>
            ) : undefined
          }
        />
      ) : clients.length === 0 ? (
        <EmptyState
          title="Cadastre um cliente primeiro"
          description="Cada comparação usa a marca e a memória de um cliente."
        />
      ) : (
        <CompareForm
          // Formulário novo (e chave nova) depois de cada comparação.
          key={c ?? "nova"}
          requestKey={newRunKey()}
          clients={clients}
          defaultClientId={comparison?.clientId ?? (clients.length === 1 ? clients[0]!.id : "")}
          tasks={Object.entries(COMPARE_TASKS)}
          objectives={Object.entries(OBJECTIVE_LABELS)}
          groups={groupsOf(options)}
        />
      )}

      <SectionTitle className="mt-10">Placar</SectionTitle>
      <Tally rows={tally} />
      {tally.length ? (
        <p className="mt-3 text-base text-muted">
          Conta as comparações votadas{canManage ? "" : " dos clientes que você acessa"}. O placar não muda nada
          sozinho: quem faz cada tarefa é escolhido em{" "}
          <Link href="/integracoes" className="text-accent hover:underline">
            Integrações
          </Link>
          .
        </p>
      ) : null}

      {recent.length ? (
        <>
          <SectionTitle className="mt-10">Comparações recentes</SectionTitle>
          <Table>
            <thead>
              <tr>
                <Th>Data</Th>
                <Th>Cliente</Th>
                <Th>Tarefa</Th>
                <Th>Pedido</Th>
                <Th>Voto</Th>
              </tr>
            </thead>
            <tbody>
              {recent.map((r) => (
                <tr key={r.id}>
                  <Td className="font-mono text-sm whitespace-nowrap text-muted">{formatDateTime(r.createdAt)}</Td>
                  <Td>{r.clientName}</Td>
                  <Td className="whitespace-nowrap">{COMPARE_TASKS[r.task]}</Td>
                  <Td className="max-w-md">
                    <Link
                      href={`/comparar?c=${r.id}`}
                      className="line-clamp-1 text-fg underline-offset-4 hover:underline"
                    >
                      {r.request}
                    </Link>
                  </Td>
                  <Td className="text-muted">{r.voted ? "Votada" : "Sem voto"}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </>
      ) : null}
    </>
  );
}

/** Opções por IA; vêm marcados os modelos padrão das três primeiras (com uma IA só, os dois primeiros dela). */
function groupsOf(options: CompareOption[]) {
  const defaults = options.filter((o) => o.isDefault);
  const checked = new Set(defaults.length > 1 ? defaults.slice(0, 3) : options.slice(0, 2));
  return AI_IDS.filter((id) => options.some((o) => o.id === id)).map((id) => ({
    ai: AI_INFO[id].name,
    models: options
      .filter((o) => o.id === id)
      .map((o) => ({ value: `${o.id}:${o.model}`, label: aiModelLabel(o.model), checked: checked.has(o) })),
  }));
}

function Result({ v }: { v: ComparisonView }) {
  const answered = v.candidates.filter((c) => c.text).length;
  return (
    <section aria-label="Resultado da comparação">
      <SectionTitle aside={<span className="font-mono">{formatDateTime(v.createdAt)}</span>}>
        {COMPARE_TASKS[v.task]} · {v.clientName}
      </SectionTitle>
      <p className="mb-4 max-w-3xl text-base whitespace-pre-wrap text-muted">
        {OBJECTIVE_LABELS[v.objective]}: {v.request}
      </p>
      {v.canVote ? (
        <Alert title="Qual ficou melhor?">
          {answered < v.candidates.length ? "Uma das IAs não respondeu. " : ""}
          Os nomes e o custo aparecem depois do voto, que é definitivo.
        </Alert>
      ) : v.chosen ? (
        <Alert tone="success" title={`Escolhida: ${v.chosen}`}>
          {v.votedByName ? `Voto de ${v.votedByName}.` : null}
        </Alert>
      ) : (
        <Alert tone="warning" title="Sem votação">
          Menos de duas IAs responderam. Veja o motivo em cada uma.
        </Alert>
      )}
      <div className={`mt-4 grid items-start gap-6 ${v.candidates.length === 3 ? "lg:grid-cols-3" : "lg:grid-cols-2"}`}>
        {v.candidates.map((c) => (
          <Candidate key={c.label} c={c} v={v} />
        ))}
      </div>
    </section>
  );
}

function Candidate({ c, v }: { c: CandidateView; v: ComparisonView }) {
  return (
    <Card>
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2">
        <h3 className="text-base font-semibold text-fg">
          Resposta {c.label}
          {c.reveal ? (
            <span className="font-normal text-muted">
              {" "}
              · {AI_INFO[c.reveal.id].name}, {aiModelLabel(c.reveal.model)}
            </span>
          ) : null}
        </h3>
        {v.chosen === c.label ? <Badge tone="success">Escolhida</Badge> : null}
        {v.canVote && c.text ? <VoteButton id={v.id} label={c.label} /> : null}
      </div>
      <div className="space-y-3 p-4 text-base leading-relaxed">
        {c.text ? (
          <Answer text={c.text} />
        ) : (
          <p className="text-muted">{c.reveal?.error ?? "Esta IA não respondeu."}</p>
        )}
        {c.reveal ? (
          <p className="border-t border-line pt-3 font-mono text-sm text-muted">
            {c.reveal.costUsd === null ? "sem tarifa" : formatUsd(c.reveal.costUsd, 4)}
            {c.reveal.durationMs ? ` · ${(c.reveal.durationMs / 1000).toFixed(1).replace(".", ",")} s` : ""}
          </p>
        ) : null}
      </div>
    </Card>
  );
}

function Answer({ text }: { text: CandidateText }) {
  if (text.kind === "ideas") {
    return (
      <ol className="list-decimal space-y-3 pl-5">
        {text.ideas.map((i, n) => (
          <li key={n}>
            <span className="font-medium text-fg">{i.title}</span>
            <span className="block text-muted">{i.angle}</span>
            <span className="block text-fg">{i.hook}</span>
          </li>
        ))}
      </ol>
    );
  }
  return (
    <>
      <div>
        <div className="text-sm text-muted">Na arte</div>
        <p className="font-medium text-fg">{text.title}</p>
        {text.body ? <p className="text-fg">{text.body}</p> : null}
      </div>
      <div>
        <div className="text-sm text-muted">Legenda</div>
        <p className="whitespace-pre-wrap text-fg">{text.caption}</p>
      </div>
      {text.hashtags.length ? <p className="text-muted">{text.hashtags.join(" ")}</p> : null}
    </>
  );
}

function Tally({ rows }: { rows: TallyRow[] }) {
  if (rows.length === 0) return <EmptyState title="Nenhum voto ainda" />;
  return (
    <Table>
      <thead>
        <tr>
          <Th>Tarefa</Th>
          <Th>IA</Th>
          <Th className="text-right">Votos</Th>
          <Th className="text-right">Comparações</Th>
          <Th className="text-right">Custo médio</Th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={`${r.task}:${r.id}:${r.model}`}>
            <Td>{COMPARE_TASKS[r.task]}</Td>
            <Td>
              {AI_INFO[r.id].name}, {aiModelLabel(r.model)}
            </Td>
            <Td className="text-right font-mono text-sm">{r.wins}</Td>
            <Td className="text-right font-mono text-sm">{r.shown}</Td>
            <Td className="text-right font-mono text-sm">
              {r.avgCostUsd === null ? "sem tarifa" : formatUsd(r.avgCostUsd, 4)}
            </Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
