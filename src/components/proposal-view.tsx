import { formatBrl } from "@/lib/finance";
import { contractEnd, monthlyTotal, onceTotal, type ProposalContent, type ProposalItem } from "@/lib/proposal";

const br = (d: string) => d.split("-").reverse().join("/");

function Items({ title, items, total }: { title: string; items: ProposalItem[]; total: string }) {
  if (!items.length) return null;
  return (
    <div className="mt-4 break-inside-avoid">
      <h3 className="text-base font-medium text-fg">{title}</h3>
      <dl className="mt-2 border-t border-line text-base">
        {items.map((i, n) => (
          <div key={n} className="flex items-baseline justify-between gap-6 border-b border-line py-2">
            <dt className="min-w-0 break-words text-fg">{i.description}</dt>
            <dd className="tabular shrink-0 text-fg">{formatBrl(i.amount)}</dd>
          </div>
        ))}
        <div className="flex items-baseline justify-between gap-6 py-2 font-semibold text-fg">
          <dt>Total</dt>
          <dd className="tabular">{total}</dd>
        </div>
      </dl>
    </div>
  );
}

function Party({ label, text }: { label: string; text: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="mt-0.5 break-words whitespace-pre-line text-fg">{text}</dd>
    </div>
  );
}

/** Proposta e contrato em formato de documento, igual para a equipe, para o cliente e no PDF. */
export function ProposalView({
  organizationName,
  clientName,
  validUntil,
  content: c,
  accepted,
}: {
  organizationName: string;
  clientName: string;
  validUntil: string;
  content: ProposalContent;
  accepted: { name: string; document: string | null; at: string; hash: string } | null;
}) {
  const monthly = c.items.filter((i) => i.monthly);
  const once = c.items.filter((i) => !i.monthly);
  return (
    <article className="mx-auto max-w-4xl px-6 py-10 text-fg sm:px-10 print:max-w-none print:px-0 print:py-0">
      <header className="border-b border-line pb-6">
        <div className="text-sm text-muted">{organizationName}</div>
        <h1 className="mt-1 text-lg leading-tight font-semibold text-fg">Proposta e contrato</h1>
        <div className="mt-1 text-md text-muted">Para {clientName}</div>
        {accepted ? null : <div className="mt-1 text-sm text-muted">Válida até {br(validUntil)}</div>}
      </header>
      {c.intro ? <p className="mt-6 text-base leading-relaxed whitespace-pre-line text-fg">{c.intro}</p> : null}
      <section className="mt-8">
        <h2 className="text-md font-semibold text-fg">O que está incluído</h2>
        <Items title="Todo mês" items={monthly} total={`${formatBrl(monthlyTotal(c.items))} por mês`} />
        <Items title="Uma vez, no começo" items={once} total={formatBrl(onceTotal(c.items))} />
      </section>
      <section className="mt-10 break-inside-avoid">
        <h2 className="text-md font-semibold text-fg">Condições</h2>
        <dl className="mt-3 grid gap-4 text-base sm:grid-cols-3">
          <Party label="Começo" text={br(c.startsOn)} />
          <Party
            label="Duração"
            text={
              c.months
                ? `${c.months === 1 ? "1 mês" : `${c.months} meses`}, até ${br(contractEnd(c.startsOn, c.months))}`
                : "Sem prazo para terminar"
            }
          />
          {monthly.length ? <Party label="Vencimento da mensalidade" text={`Todo dia ${c.dueDay}`} /> : null}
        </dl>
      </section>
      <section className="mt-10 break-inside-avoid">
        <h2 className="text-md font-semibold text-fg">As partes</h2>
        <dl className="mt-3 grid gap-4 text-base sm:grid-cols-2">
          <Party label="Quem presta o serviço" text={c.agency || organizationName} />
          <Party label="Quem contrata" text={c.client || clientName} />
        </dl>
      </section>
      {c.terms ? (
        <section className="mt-10">
          <h2 className="text-md font-semibold text-fg">Contrato</h2>
          <div className="mt-3 space-y-4 text-base leading-relaxed">
            {c.terms.split(/\n{2,}/).map((p, i) => (
              <p key={i} className="break-inside-avoid break-words whitespace-pre-line text-fg">
                {p}
              </p>
            ))}
          </div>
        </section>
      ) : null}
      {accepted ? (
        <section className="mt-10 break-inside-avoid border-t border-line pt-5 text-base">
          <h2 className="text-md font-semibold text-fg">Aceite</h2>
          <p className="mt-2 text-fg">
            Aceito por {accepted.name}
            {accepted.document ? `, documento ${accepted.document}` : ""}, em{" "}
            {new Intl.DateTimeFormat("pt-BR", {
              dateStyle: "long",
              timeStyle: "short",
              timeZone: "America/Sao_Paulo",
            }).format(new Date(accepted.at))}
            .
          </p>
          <p className="mt-1 text-xs break-all text-muted">Código do texto aceito: {accepted.hash}</p>
        </section>
      ) : null}
    </article>
  );
}
