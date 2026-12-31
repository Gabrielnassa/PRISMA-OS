import Link from "next/link";
import { AREA_LABELS, TONES, TONE_LABELS, type Area, type Finding, type Tone } from "@/lib/consultant/findings";
import { Dot } from "../ui";

export const TONE_DOT = { ruim: "danger", melhorar: "warning", bom: "success" } as const satisfies Record<Tone, string>;

/** Observações por regra, das ruins para as boas, cada uma com o número e o próximo passo. */
export function FindingList({ findings }: { findings: Finding[] }) {
  if (!findings.length)
    return <p className="text-base text-muted">Ainda não há dados suficientes para avaliar este cliente.</p>;
  return (
    <div className="flex flex-col gap-5">
      {TONES.map((tone) => {
        const items = findings.filter((f) => f.tone === tone);
        if (!items.length) return null;
        return (
          <section key={tone} aria-label={TONE_LABELS[tone]}>
            <h3 className="flex items-baseline justify-between border-b border-line pb-1.5">
              <Dot tone={TONE_DOT[tone]} className="font-semibold">
                {TONE_LABELS[tone]}
              </Dot>
              <span className="tabular font-mono text-sm text-muted">{items.length}</span>
            </h3>
            <ul>
              {items.map((f) => (
                <li key={f.id} className="border-b border-line py-2.5">
                  <div className="flex items-baseline justify-between gap-3">
                    <Link href={f.href} className="font-medium text-fg underline-offset-4 hover:underline">
                      {f.title}
                    </Link>
                    <span className="shrink-0 text-sm text-muted">{AREA_LABELS[f.area]}</span>
                  </div>
                  <p className="mt-0.5 text-muted">{f.detail}</p>
                  {f.action ? <p className="mt-0.5 text-fg">{f.action}</p> : null}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

export interface PointView {
  tone: Tone;
  area: Area;
  title: string;
  reason: string;
  action: string;
}

/** Observações escritas pela IA na conversa. */
export function PointList({ points }: { points: PointView[] }) {
  if (!points.length) return null;
  return (
    <ul className="border-t border-line">
      {points.map((p, i) => (
        <li key={i} className="border-b border-line py-2">
          <div className="flex items-start gap-3">
            <Dot tone={TONE_DOT[p.tone]} className="w-32 shrink-0 text-sm">
              {TONE_LABELS[p.tone]}
            </Dot>
            <div className="min-w-0 flex-1">
              <p className="font-medium text-fg">{p.title}</p>
              {p.reason ? <p className="text-muted">{p.reason}</p> : null}
              {p.action ? <p className="text-fg">{p.action}</p> : null}
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}
