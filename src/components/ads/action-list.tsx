import Link from "next/link";
import { InlineAction } from "@/components/inline-action";
import { Dot, formatDateTime, formatRelative } from "@/components/ui";
import { windowLabel } from "@/lib/ads/dates";
import { formatDecimal, formatMoney } from "@/lib/ads/format";
import type { ImpactSide } from "@/lib/ads/impact";
import type { AdAction, AdActionStatus } from "@/server/services/ads-actions";
import { adActionOpAction } from "@/app/(app)/campanhas/actions";

const STATUS: Record<AdActionStatus, { label: string; tone: "neutral" | "success" | "warning" | "danger" }> = {
  pending: { label: "Espera aprovação", tone: "warning" },
  running: { label: "Aplicando", tone: "neutral" },
  done: { label: "Aplicada", tone: "success" },
  failed: { label: "Não aplicada", tone: "danger" },
  rejected: { label: "Recusada", tone: "neutral" },
  unknown: { label: "A conferir", tone: "danger" },
};

/** Pedidos de mudança na Meta: quem pediu, quem decidiu, como ficou e o efeito nos números. */
export function AdActionList({
  items,
  canApprove,
  showCampaign = false,
}: {
  items: AdAction[];
  canApprove: boolean;
  showCampaign?: boolean;
}) {
  return (
    <ul className="divide-y divide-line border-y border-line">
      {items.map((a) => (
        <li key={a.id} className="grid gap-x-6 gap-y-1 py-3 text-base md:grid-cols-[150px_minmax(0,1fr)_auto]">
          <Dot tone={STATUS[a.status].tone} className="self-start">
            {STATUS[a.status].label}
          </Dot>
          <div className="min-w-0">
            <p className="font-medium text-fg">{a.summary}</p>
            <p className="text-muted">
              {showCampaign ? (
                <Link href={`/campanhas/${a.campaignId}`} className="text-fg hover:underline">
                  {a.entityName}
                </Link>
              ) : (
                a.entityName
              )}
              {showCampaign ? `, ${a.clientName}` : ""}
            </p>
            {a.reason ? <p className="text-muted">Motivo: {a.reason}</p> : null}
            <p className="text-sm text-muted">
              <span title={formatDateTime(a.requestedAt)}>
                Pedida por {a.requestedByName ?? "pessoa removida"} {formatRelative(a.requestedAt)}
              </span>
              {a.decidedAt ? (
                <span title={formatDateTime(a.decidedAt)}>
                  . {a.status === "rejected" ? "Recusada" : "Aprovada"} por {a.decidedByName ?? "pessoa removida"}{" "}
                  {formatRelative(a.decidedAt)}
                </span>
              ) : null}
            </p>
            {a.error ? <p className="text-danger">{a.error}</p> : null}
            {a.impact ? <ImpactLine action={a} /> : null}
          </div>
          {canApprove && a.status === "pending" ? (
            <div className="flex items-start gap-2">
              <InlineAction
                action={adActionOpAction}
                fields={{ op: "approve", id: a.id }}
                label="Aprovar e aplicar"
                asButton
                pendingText="Aplicando..."
                confirmMessage={`${a.summary}: ${a.entityName} (${a.clientName}). A mudança vale na Meta na mesma hora.`}
              />
              <InlineAction
                action={adActionOpAction}
                fields={{ op: "reject", id: a.id }}
                label="Recusar"
                asButton
                tone="danger"
              />
            </div>
          ) : canApprove && a.canCheck ? (
            <InlineAction
              action={adActionOpAction}
              fields={{ op: "check", id: a.id }}
              label="Conferir na Meta"
              pendingText="Conferindo..."
            />
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function ImpactLine({ action: a }: { action: AdAction }) {
  const { before, after } = a.impact!;
  const text = (s: ImpactSide) =>
    `${formatMoney(s.spendPerDay, a.currency)} e ${formatDecimal(s.resultsPerDay, 1)} resultados por dia${s.costPerResult === null ? "" : `, ${formatMoney(s.costPerResult, a.currency)} cada`}`;
  return (
    <div className="mt-1 text-sm text-muted">
      <p>
        Antes ({windowLabel(before.window)}): {text(before)}.
      </p>
      <p>
        {after
          ? `Depois (${windowLabel(after.window)}): ${text(after)}.`
          : "Depois: o primeiro dia completo ainda não terminou."}
      </p>
    </div>
  );
}
