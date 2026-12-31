"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

/** Um dia do gráfico; textos já formatados no servidor. `spend` nulo = dia sem número. */
export interface ChartDay {
  date: string;
  label: string;
  spend: number | null;
  spendText: string;
  /** Nulo quando não houve resultado no dia: a linha fica interrompida. */
  cost: number | null;
  costText: string;
  resultsText: string;
}

const HEIGHT = 120;
const LEFT = 76;

/** Próximo valor "redondo" (1, 2, 2,5, 5 × 10ⁿ) acima do máximo. */
function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((x) => x >= v) ?? 10 * p;
}

/**
 * Gasto e custo por resultado de cada dia, em dois gráficos com o mesmo eixo de
 * datas (nunca duas escalas no mesmo). Dia sem número fica vazio: a linha não
 * liga os vizinhos. Setas do teclado percorrem os dias.
 */
export function DailyChart({
  days,
  costName,
  goal,
  axis,
}: {
  days: ChartDay[];
  /** "CPL" ou "CPA". */
  costName: string;
  goal: { value: number; text: string } | null;
  /** Símbolo e formato da moeda, para o eixo. */
  axis: { currency: string };
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(900);
  const [active, setActive] = useState<number | null>(null);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(280, Math.round(entry!.contentRect.width))));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Casas decimais iguais nas três marcas do eixo, só quando a metade não é inteira.
  const money = (v: number, max: number) =>
    new Intl.NumberFormat("pt-BR", {
      style: "currency",
      currency: axis.currency,
      minimumFractionDigits: Number.isInteger(max / 2) ? 0 : 2,
      maximumFractionDigits: Number.isInteger(max / 2) ? 0 : 2,
    })
      .format(v)
      .replace(/[\u00a0\u202f]/g, " ");
  const step = (width - LEFT) / Math.max(1, days.length);
  const x = (i: number) => LEFT + step * (i + 0.5);
  const costMax = niceMax(Math.max(goal?.value ?? 0, ...days.map((d) => d.cost ?? 0)));
  const spendMax = niceMax(Math.max(0, ...days.map((d) => d.spend ?? 0)));
  const y = (v: number, max: number) => HEIGHT - (v / max) * (HEIGHT - 8);

  // Trechos contínuos: um dia sem custo encerra o trecho.
  const segments: number[][] = [];
  days.forEach((d, i) => {
    if (d.cost === null) return;
    const last = segments.at(-1);
    if (last && last.at(-1) === i - 1) last.push(i);
    else segments.push([i]);
  });

  const pick = (e: PointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    const i = Math.floor((e.clientX - r.left - LEFT) / step);
    setActive(i >= 0 && i < days.length ? i : null);
  };
  const onKey = (e: KeyboardEvent) => {
    const last = days.length - 1;
    const next = {
      ArrowRight: Math.min(last, (active ?? -1) + 1),
      ArrowLeft: Math.max(0, (active ?? last + 1) - 1),
      Home: 0,
      End: last,
    }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    setActive(next);
  };

  const shown = active === null ? null : days[active]!;
  const labelEvery = Math.ceil(days.length / Math.max(2, Math.floor((width - LEFT) / 64)));
  const grid = (max: number) =>
    [0, max / 2, max].map((v) => (
      <g key={v}>
        <line x1={LEFT} x2={width} y1={y(v, max)} y2={y(v, max)} className="stroke-line" strokeWidth={1} />
        <text x={LEFT - 8} y={y(v, max) + 4} textAnchor="end" className="tabular fill-muted font-mono text-xs">
          {money(v, max)}
        </text>
      </g>
    ));
  const cursor =
    active === null ? null : (
      <line x1={x(active)} x2={x(active)} y1={0} y2={HEIGHT} className="stroke-control" strokeWidth={1} />
    );

  return (
    <div>
      <p className="tabular mb-3 min-h-5 text-base text-muted" aria-live="polite">
        {shown ? (
          <>
            <span className="font-mono text-fg">{shown.label}</span>
            {shown.spend === null
              ? " · sem número neste dia"
              : ` · gasto ${shown.spendText} · ${shown.resultsText} · ${costName} ${shown.costText}`}
          </>
        ) : (
          "Passe o mouse ou use as setas para ver cada dia."
        )}
      </p>
      <div
        ref={box}
        role="group"
        aria-label={`Gráfico por dia: ${costName} e gasto. Use as setas para percorrer os dias; os mesmos números estão em Ver em tabela.`}
        tabIndex={0}
        onKeyDown={onKey}
        onPointerMove={pick}
        onPointerDown={pick}
        onPointerLeave={() => setActive(null)}
        onBlur={() => setActive(null)}
        className="flex touch-pan-y flex-col gap-4"
      >
        <figure>
          <figcaption className="mb-1 text-sm text-muted">{costName} por dia</figcaption>
          <svg viewBox={`0 0 ${width} ${HEIGHT + 6}`} className="block w-full" aria-hidden>
            {grid(costMax)}
            {goal ? (
              <>
                <line
                  x1={LEFT}
                  x2={width}
                  y1={y(goal.value, costMax)}
                  y2={y(goal.value, costMax)}
                  className="stroke-muted"
                  strokeWidth={1}
                  strokeDasharray="4 4"
                />
                {/* Meta no topo da escala: o texto vai para baixo da linha, senão sai do gráfico. */}
                <text
                  x={width}
                  y={y(goal.value, costMax) + (y(goal.value, costMax) < 16 ? 14 : -5)}
                  textAnchor="end"
                  className="tabular fill-muted text-xs"
                >
                  Meta {goal.text}
                </text>
              </>
            ) : null}
            {cursor}
            {segments.map((s) =>
              s.length === 1 ? (
                <circle key={s[0]} cx={x(s[0]!)} cy={y(days[s[0]!]!.cost!, costMax)} r={3} className="fill-accent" />
              ) : (
                <polyline
                  key={s[0]}
                  points={s.map((i) => `${x(i)},${y(days[i]!.cost!, costMax)}`).join(" ")}
                  className="fill-none stroke-accent"
                  strokeWidth={2}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              ),
            )}
            {active !== null && shown?.cost != null ? (
              <circle
                cx={x(active)}
                cy={y(shown.cost, costMax)}
                r={4}
                className="fill-accent stroke-bg"
                strokeWidth={2}
              />
            ) : null}
          </svg>
        </figure>
        <figure>
          <figcaption className="mb-1 text-sm text-muted">Gasto por dia</figcaption>
          <svg viewBox={`0 0 ${width} ${HEIGHT + 20}`} className="block w-full" aria-hidden>
            {grid(spendMax)}
            {cursor}
            {days.map((d, i) => {
              if (!d.spend) return null;
              const w = Math.max(2, Math.min(24, step - 2));
              const top = y(d.spend, spendMax);
              return (
                <rect
                  key={d.date}
                  x={x(i) - w / 2}
                  y={top}
                  width={w}
                  height={HEIGHT - top}
                  className={active === i ? "fill-fg" : "fill-muted"}
                />
              );
            })}
            {days.map((d, i) =>
              i % labelEvery === 0 ? (
                <text
                  key={d.date}
                  x={x(i)}
                  y={HEIGHT + 15}
                  textAnchor="middle"
                  className="tabular fill-muted font-mono text-xs"
                >
                  {d.label}
                </text>
              ) : null,
            )}
          </svg>
        </figure>
      </div>
    </div>
  );
}
