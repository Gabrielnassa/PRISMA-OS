import type { Metadata } from "next";
import { requireAuth } from "@/server/auth/next";
import { can } from "@/server/authz/permissions";
import { listClients } from "@/server/services/clients";
import { clientBestTimes, schedulePlan } from "@/server/services/best-time";
import { BestTimesCard } from "@/components/best-times";
import { Alert, Card, CardHeader, EmptyState, PageHeader, Select, buttonClass } from "@/components/ui";
import { PlanForm } from "./plan-form";

export const metadata: Metadata = { title: "Agendar peças aprovadas" };

export default async function SchedulePage({ searchParams }: { searchParams: Promise<{ cliente?: string }> }) {
  const auth = await requireAuth();
  const sp = await searchParams;
  if (!can(auth.role, "social.publish"))
    return <Alert tone="warning" title="Seu acesso não permite agendar publicações." />;
  const clients = await listClients(auth, { includeArchived: false });
  const client = clients.find((c) => c.id === sp.cliente) ?? (clients.length === 1 ? clients[0] : undefined);
  const [times, plan] = client
    ? await Promise.all([clientBestTimes(auth, client.id), schedulePlan(auth, client.id)])
    : [[], []];
  return (
    <>
      <PageHeader
        eyebrow={<a href="/publicacoes">Publicações</a>}
        title="Agendar peças aprovadas"
        description="Cada peça recebe o próximo melhor horário livre do perfil, no máximo uma por dia no feed e uma nos stories. Confira, ajuste e confirme."
      />
      <form className="mb-5 flex flex-wrap gap-2" action="/publicacoes/agendar">
        <Select name="cliente" defaultValue={client?.id ?? ""} aria-label="Cliente" className="w-60" required>
          <option value="" disabled>
            Cliente...
          </option>
          {clients.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
        <button type="submit" className={buttonClass("secondary")}>
          Ver
        </button>
      </form>
      {!client ? (
        <EmptyState title="Escolha um cliente" description="Os horários são calculados para cada perfil." />
      ) : (
        <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_22rem]">
          <Card>
            <CardHeader
              title="Peças sem data"
              description={plan.length === 1 ? "1 peça aprovada" : `${plan.length} peças aprovadas`}
            />
            {plan.length ? (
              <PlanForm
                // Depois de agendar, a lista muda: começa de novo com o que sobrou.
                key={plan.map((p) => p.contentId).join()}
                clientId={client.id}
                rows={plan.map((p) => ({
                  contentId: p.contentId,
                  title: p.title,
                  format: p.format,
                  accounts: p.accounts.map((a) => a.label),
                  blocked: p.blocked,
                  at: p.suggestion?.at ?? null,
                  reason: p.suggestion?.reason ?? null,
                }))}
              />
            ) : (
              <p className="px-4 py-4 text-base text-muted">Nenhuma peça aprovada esperando data.</p>
            )}
          </Card>
          <BestTimesCard clientId={client.id} items={times} canRefresh />
        </div>
      )}
    </>
  );
}
