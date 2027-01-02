import Link from "next/link";
import type { ReactNode } from "react";
import type { Step } from "@/lib/steps";
import { Card, CardHeader, cx } from "./ui";

/** Lista de começo: o que já está pronto e o que falta, cada passo com o seu link. */
export function StepsCard({ steps, actions, className }: { steps: Step[]; actions?: ReactNode; className?: string }) {
  const next = steps.find((s) => !s.done)?.id;
  return (
    <Card className={className}>
      <CardHeader
        title="Primeiros passos"
        description={`${steps.filter((s) => s.done).length} de ${steps.length} concluídos`}
        actions={actions}
      />
      <ol className="grid gap-px bg-surface-2 sm:grid-cols-2 xl:grid-cols-3 [&>*]:bg-surface">
        {steps.map((st) => (
          <li key={st.id}>
            <Link
              href={st.href}
              aria-current={st.id === next ? "step" : undefined}
              className="flex h-full items-start gap-3 px-5 py-3.5 transition-colors hover:bg-surface"
            >
              <span
                aria-hidden
                className={cx(
                  "mt-0.5 size-5 shrink-0 rounded-full",
                  st.done
                    ? "flex items-center justify-center bg-ok/15 text-xs text-ok"
                    : st.id === next
                      ? "border-2 border-accent"
                      : "border border-control",
                )}
              >
                {st.done ? "✓" : null}
              </span>
              <span className="min-w-0">
                <span className={cx("block text-base", st.done ? "text-muted" : "font-medium text-fg")}>
                  {st.label}
                </span>
                <span className="block text-sm text-muted">
                  <span className="sr-only">{st.done ? "Pronto: " : "Pendente: "}</span>
                  {st.hint}
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ol>
    </Card>
  );
}
