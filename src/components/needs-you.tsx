import Link from "next/link";
import type { Finding } from "@/lib/consultant/findings";
import { Dot, LinkButton, SectionTitle } from "./ui";

const LIMIT = 8;

interface Item {
  client: { clientId: string; clientName: string };
  finding: Finding;
}

/** Tudo o que está ruim, de todos os clientes, com o número e o que fazer. */
export function NeedsYou({ items }: { items: Item[] }) {
  return (
    <section aria-label="Precisa de você" data-dia className="mb-10">
      <SectionTitle
        aside={
          <LinkButton href="/consultor" variant="ghost" size="sm">
            {items.length > LIMIT ? `Ver os ${items.length} no Consultor` : "Abrir o Consultor"}
          </LinkButton>
        }
      >
        Precisa de você
      </SectionTitle>
      {items.length === 0 ? (
        <p className="border-t border-line py-3 text-base">
          <Dot tone="success">Nada ruim nos clientes agora.</Dot>
        </p>
      ) : (
        <ul className="border-t border-line">
          {items.slice(0, LIMIT).map(({ client, finding: f }) => (
            <li key={`${client.clientId}:${f.id}`} className="border-b border-line">
              <Link
                href={f.href}
                className="grid gap-x-6 gap-y-0.5 py-2.5 hover:bg-surface-2 md:grid-cols-[180px_minmax(0,1fr)_minmax(0,1fr)] md:px-2"
              >
                <span className="truncate text-muted">{client.clientName}</span>
                <span className="min-w-0">
                  <Dot tone="danger" className="font-medium">
                    {f.title}
                  </Dot>
                  <span className="block text-sm text-muted">{f.detail}</span>
                </span>
                <span className="text-fg">{f.action}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
