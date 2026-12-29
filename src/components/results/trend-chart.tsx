import { cx } from "@/components/ui";

export interface TrendPoint {
  label: string;
  /** Texto do valor já formatado. */
  text: string;
  value: number | null;
}

/** Passo redondo (1, 2, 2,5 ou 5 vezes potência de dez) para umas três divisões. */
function niceScale(values: number[]): { lo: number; hi: number; ticks: number[] } {
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || Math.abs(max) || 1;
  const raw = span / 3;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].find((m) => m * pow >= raw) ?? 10) * pow;
  const first = Math.floor(min / step);
  let last = Math.ceil(max / step);
  if (last === first) last++;
  const ticks = Array.from({ length: last - first + 1 }, (_, i) => (first + i) * step);
  return { lo: ticks[0]!, hi: ticks.at(-1)!, ticks };
}

/**
 * Linha de uma métrica no tempo, em SVG, sem biblioteca. Mês sem valor deixa um
 * vão na linha. Os pontos e textos são HTML por cima do SVG, para o tamanho da
 * letra não mudar com a largura. A tabela ao lado traz os mesmos números.
 */
export function TrendChart({
  title,
  points,
  format,
}: {
  title: string;
  points: TrendPoint[];
  format: (v: number) => string;
}) {
  const known = points.flatMap((p) => (p.value === null ? [] : [p.value]));
  if (known.length < 2)
    return <p className="py-3 text-base text-muted">São precisos dois meses com valor para mostrar a evolução.</p>;
  const { lo, hi, ticks } = niceScale(known);
  const x = (i: number) => ((i + 0.5) / points.length) * 100;
  const y = (v: number) => 100 - ((v - lo) / (hi - lo)) * 100;
  const segments: string[] = [];
  let current: string[] = [];
  points.forEach((p, i) => {
    if (p.value === null) {
      if (current.length > 1) segments.push(current.join(" "));
      current = [];
    } else current.push(`${x(i)},${y(p.value)}`);
  });
  if (current.length > 1) segments.push(current.join(" "));
  const lastIndex = points.findLastIndex((p) => p.value !== null);
  const summary = `${title}: ${points.map((p) => `${p.label}, ${p.value === null ? "sem valor" : p.text}`).join("; ")}.`;
  return (
    <figure role="img" aria-label={summary} className="py-2">
      <div className="flex">
        <div className="relative h-40 w-20 shrink-0" aria-hidden>
          {ticks.map((t) => (
            <span
              key={t}
              className="tabular absolute right-2 -translate-y-1/2 font-mono text-xs text-muted"
              style={{ top: `${y(t)}%` }}
            >
              {format(t)}
            </span>
          ))}
        </div>
        <div className="relative h-40 min-w-0 flex-1" aria-hidden>
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible">
            {ticks.map((t) => (
              <line
                key={t}
                x1="0"
                x2="100"
                y1={y(t)}
                y2={y(t)}
                className="stroke-line"
                strokeWidth="1"
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {segments.map((s) => (
              <polyline
                key={s}
                points={s}
                fill="none"
                className="stroke-accent"
                strokeWidth="2"
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            ))}
          </svg>
          {points.map((p, i) =>
            p.value === null ? null : (
              <div
                key={p.label}
                className="group absolute inset-y-0 -translate-x-1/2"
                style={{ left: `${x(i)}%`, width: `${100 / points.length}%` }}
              >
                <span className="absolute inset-y-0 left-1/2 w-px bg-line opacity-0 group-hover:opacity-100" />
                <span
                  className="absolute left-1/2 size-2 -translate-1/2 rounded-full bg-accent ring-2 ring-bg"
                  style={{ top: `${y(p.value)}%` }}
                />
                <span
                  className={cx(
                    "tabular absolute left-1/2 z-10 -translate-x-1/2 bg-bg px-1 font-mono text-xs whitespace-nowrap text-fg",
                    i === lastIndex ? "font-medium" : "opacity-0 group-hover:opacity-100",
                  )}
                  // Rótulo acima do ponto; perto do topo, abaixo.
                  style={{ top: `calc(${y(p.value)}% ${y(p.value) < 16 ? "+ 8px" : "- 24px"})` }}
                >
                  {p.text}
                </span>
              </div>
            ),
          )}
        </div>
      </div>
      <div className="mt-1.5 ml-20 flex" aria-hidden>
        {points.map((p, i) => (
          <span
            key={p.label}
            className={cx(
              "tabular min-w-0 flex-1 text-center text-xs whitespace-nowrap text-muted",
              points.length > 6 && (points.length - 1 - i) % 2 === 1 && "max-sm:invisible",
            )}
          >
            {p.label}
          </span>
        ))}
      </div>
    </figure>
  );
}
