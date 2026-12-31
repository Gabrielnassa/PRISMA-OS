import Link from "next/link";
import { byUrgency, type Finding } from "@/lib/consultant/findings";
import { plural } from "@/lib/text";
import { Dot, LinkButton, SectionTitle } from "./ui";

const CLIENTS = 6;
/** Além do principal, quantos problemas do mesmo cliente aparecem em uma linha. */
const OTHERS = 3;

interface Item {
  client: { clientId: string; clientName: string };
  finding: Finding;
}

/** O que está ruim, um bloco por cliente: o mais grave com o que fazer, os demais em uma linha. */
export function NeedsYou({ items }: { items: Item[] }) {
  const byClient = new Map<string, Item[]>();
  for (const i of items) byClient.set(i.client.clientId, [...(byClient.get(i.client.clientId) ?? []), i]);
  const groups = [...byClient.values()].map((g) => g.sort((a, b) => byUrgency(a.finding, b.finding)));
  const hidden = groups.length - CLIENTS;
  return (
    <section aria-label="Precisa de você" data-dia className="mb-10">
      <SectionTitle
        aside={
          <LinkButton href="/consultor" variant="ghost" size="sm">
            {hidden > 0 ? `Mais ${plural(hidden, "cliente", "clientes")} no Consultor` : "Abrir o Consultor"}
          </LinkButton>
        }
      >
        Precisa de você
      </SectionTitle>
      {groups.length === 0 ? (
        <p className="border-t border-line py-3 text-base">
          <Dot tone="success">Nada ruim nos clientes agora.</Dot>
        </p>
      ) : (
        <ul className="border-t border-line">
          {groups.slice(0, CLIENTS).map((group) => {
            const { client, finding: main } = group[0]!;
            const others = group.slice(1, 1 + OTHERS);
            const rest = group.length - 1 - others.length;
            return (
              <li
                key={client.clientId}
                className="grid gap-x-6 gap-y-1 border-b border-line py-3 md:grid-cols-[180px_minmax(0,1fr)]"
              >
                <div className="flex min-w-0 items-baseline justify-between gap-3 md:block md:px-2">
                  <Link
                    href={`/consultor?cliente=${client.clientId}`}
                    className="block truncate font-medium text-fg underline-offset-4 hover:underline"
                  >
                    {client.clientName}
                  </Link>
                  <span className="shrink-0 text-sm text-muted">
                    {plural(group.length, "ponto ruim", "pontos ruins")}
                  </span>
                </div>
                <div className="min-w-0">
                  <Link
                    href={main.href}
                    className="grid gap-x-6 gap-y-0.5 rounded-sm hover:bg-surface-2 md:grid-cols-2 md:px-2 md:py-0.5"
                  >
                    <span className="min-w-0">
                      <Dot tone="danger" className="font-medium">
                        {main.title}
                      </Dot>
                      <span className="block text-sm text-muted">{main.detail}</span>
                    </span>
                    <span className="text-fg">{main.action}</span>
                  </Link>
                  {others.length ? (
                    <ul className="mt-1 flex flex-wrap gap-x-5 gap-y-0.5 text-sm md:px-2">
                      {others.map((i) => (
                        <li key={i.finding.id}>
                          <Link
                            href={i.finding.href}
                            className="text-muted underline-offset-4 hover:text-fg hover:underline"
                          >
                            {i.finding.title}
                          </Link>
                        </li>
                      ))}
                      {rest > 0 ? (
                        <li>
                          <Link
                            href={`/consultor?cliente=${client.clientId}`}
                            className="text-muted underline-offset-4 hover:text-fg hover:underline"
                          >
                            e mais {rest}
                          </Link>
                        </li>
                      ) : null}
                    </ul>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
