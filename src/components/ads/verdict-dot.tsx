import { Dot } from "@/components/ui";
import { VERDICT_LABELS, type Verdict } from "@/lib/ads/verdict";

const TONES = { boa: "success", atencao: "warning", ruim: "danger", sem_dados: "neutral" } as const;

/** Veredito: ponto e texto, nunca só a cor. */
export function VerdictDot({ verdict, title }: { verdict: Verdict; title?: string }) {
  return (
    <Dot tone={TONES[verdict]} title={title}>
      {VERDICT_LABELS[verdict]}
    </Dot>
  );
}
