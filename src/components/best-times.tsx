import { CONFIDENCE_LABELS, slotLabel, slotReason, WEEKDAYS } from "@/lib/best-time";
import type { NetworkBestTimes } from "@/server/services/best-time";
import { Card, CardHeader, formatDateTime } from "./ui";
import { RefreshHistory } from "./refresh-history";

const pct = (lift: number) => {
  const v = Math.round((lift - 1) * 100);
  return v === 0 ? "no normal" : `${v > 0 ? "+" : "−"}${Math.abs(v)}%`;
};

/** Melhor dia e horário por rede, com a base da conta sempre visível. */
export function BestTimesCard({
  clientId,
  items,
  canRefresh,
}: {
  clientId: string;
  items: NetworkBestTimes[];
  canRefresh: boolean;
}) {
  const readable = items.some((t) => t.accountId && (t.network === "instagram" || t.network === "facebook"));
  return (
    <Card>
      <CardHeader
        title="Melhor dia e horário para postar"
        description="Horário de Brasília"
        actions={canRefresh && readable ? <RefreshHistory clientId={clientId} /> : null}
      />
      <div className="divide-y divide-line">
        {items.map((t) => {
          const best = t.days[0];
          const worst = t.days.at(-1);
          return (
            <section key={t.network} aria-label={t.networkLabel} className="px-4 py-3">
              <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <h3 className="text-base font-medium text-fg">{t.networkLabel}</h3>
                <span className="text-sm text-muted">
                  {t.confidence === "inicial"
                    ? CONFIDENCE_LABELS.inicial
                    : `${CONFIDENCE_LABELS[t.confidence]} · ${t.sample} posts do perfil`}
                </span>
              </div>
              <ol className="text-base">
                {t.slots.map((s, i) => (
                  <li key={`${s.weekday}-${s.hour}`} className="flex flex-wrap items-baseline gap-x-3 py-1">
                    <span className="tabular w-4 shrink-0 text-sm text-faint">{i + 1}</span>
                    <span className="tabular w-32 shrink-0 text-fg">{slotLabel(s)}</span>
                    {s.source === "historico" ? (
                      <span className="text-sm text-muted">{slotReason(s, t.study)}</span>
                    ) : null}
                  </li>
                ))}
              </ol>
              {best && worst && t.days.length > 1 ? (
                <p className="mt-2 text-sm text-muted">
                  Melhor dia: {WEEKDAYS[best.weekday]} ({pct(best.lift)}). Pior: {WEEKDAYS[worst.weekday]} (
                  {pct(worst.lift)}).
                </p>
              ) : null}
              {t.toTest ? (
                <p className="mt-1 text-sm text-muted">
                  Vale testar {slotLabel(t.toTest)}: o perfil ainda não postou nesse horário.
                </p>
              ) : null}
              {t.confidence === "inicial" ? (
                <p className="mt-2 text-sm text-muted">
                  {t.accountId
                    ? `O perfil tem ${t.sample} ${t.sample === 1 ? "post com números" : "posts com números"}; a partir de 10 a conta passa a ser dele.`
                    : "Conecte o Instagram ou o Facebook para calcular pelo histórico do perfil."}{" "}
                  Por enquanto, vale o{" "}
                  <a href={t.study.url} target="_blank" rel="noreferrer" className="text-accent hover:underline">
                    estudo da {t.study.name}
                  </a>{" "}
                  ({t.study.posts}, {t.study.published}), que é mundial.
                </p>
              ) : null}
              {t.error ? <p className="mt-2 text-sm text-warn">Última leitura falhou. {t.error}</p> : null}
              {t.syncedAt && !t.error ? (
                <p className="mt-1 text-sm text-faint">Perfil lido em {formatDateTime(t.syncedAt)}</p>
              ) : null}
            </section>
          );
        })}
      </div>
    </Card>
  );
}
