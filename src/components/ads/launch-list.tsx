import Link from "next/link";
import { InlineAction } from "@/components/inline-action";
import { Dot, formatDateTime, formatRelative } from "@/components/ui";
import type { AdLaunch, AdLaunchStatus } from "@/server/services/ads-launches";
import { adLaunchOpAction } from "@/app/(app)/criativos/actions";

const STATUS: Record<AdLaunchStatus, { label: string; tone: "neutral" | "success" | "warning" | "danger" }> = {
  pending: { label: "Espera aprovação", tone: "warning" },
  running: { label: "Criando na Meta", tone: "neutral" },
  done: { label: "Na Meta, pausado", tone: "success" },
  failed: { label: "Não criado", tone: "danger" },
  rejected: { label: "Recusado", tone: "neutral" },
};

/** Anúncios pedidos pelo PRISMA: para onde vão, quem pediu e quem decidiu. */
export function AdLaunchList({
  items,
  canApprove,
  showCreative = false,
}: {
  items: AdLaunch[];
  canApprove: boolean;
  showCreative?: boolean;
}) {
  return (
    <ul className="divide-y divide-line border-y border-line">
      {items.map((l) => (
        <li key={l.id} className="grid gap-x-6 gap-y-2 py-3 text-base md:grid-cols-[150px_minmax(0,1fr)_auto]">
          <Dot tone={STATUS[l.status].tone} className="self-start">
            {STATUS[l.status].label}
          </Dot>
          <div className="min-w-0">
            <p className="font-medium break-words text-fg">
              {showCreative && l.creativeId ? (
                <Link href={`/criativos/${l.creativeId}`} className="hover:underline">
                  {l.name}
                </Link>
              ) : (
                l.name
              )}
            </p>
            <p className="text-muted">
              Anúncio novo no conjunto {l.adsetName}
              {showCreative ? `, ${l.clientName}` : ""}. Destino igual ao de {l.modelName}
              {l.link ? `, com o endereço ${l.link}` : ""}.
            </p>
            {l.rightsNote ? (
              <p className="text-danger">Pedido confirmado sem autorização de uso. {l.rightsNote}</p>
            ) : null}
            <p className="text-sm text-muted">
              <span title={formatDateTime(l.requestedAt)}>
                Pedido por {l.requestedByName ?? "pessoa removida"} {formatRelative(l.requestedAt)}
              </span>
              {l.decidedAt ? (
                <span title={formatDateTime(l.decidedAt)}>
                  . {l.status === "rejected" ? "Recusado" : "Aprovado"} por {l.decidedByName ?? "pessoa removida"}{" "}
                  {formatRelative(l.decidedAt)}
                </span>
              ) : null}
            </p>
            {l.error ? <p className="text-danger">{l.error}</p> : null}
            {l.metaUrl ? (
              <p className="flex flex-wrap gap-x-4">
                <a href={l.metaUrl} target="_blank" rel="noreferrer" className="text-accent hover:underline">
                  Ver na Meta
                </a>
                {l.campaignId ? (
                  <Link href={`/campanhas/${l.campaignId}`} className="text-accent hover:underline">
                    Abrir a campanha para religar
                  </Link>
                ) : null}
              </p>
            ) : null}
          </div>
          {canApprove && l.status === "pending" ? (
            <div className="flex items-start gap-2">
              <InlineAction
                action={adLaunchOpAction}
                fields={{ op: "approve", id: l.id }}
                label="Aprovar e criar"
                asButton
                pendingText="Enviando..."
                confirmMessage={`Criar ${l.name} na conta de ${l.clientName}, no conjunto ${l.adsetName}. O anúncio entra pausado e não gasta nada até ser religado.`}
              />
              <InlineAction
                action={adLaunchOpAction}
                fields={{ op: "reject", id: l.id }}
                label="Recusar"
                asButton
                tone="danger"
              />
            </div>
          ) : canApprove && l.status === "failed" ? (
            <InlineAction
              action={adLaunchOpAction}
              fields={{ op: "retry", id: l.id }}
              label="Tentar de novo"
              asButton
              pendingText="Enviando..."
            />
          ) : null}
        </li>
      ))}
    </ul>
  );
}
