"use client";

import { useServerAction } from "@/components/server-action";
import { ActionForm, FormMessage, SubmitButton } from "@/components/form";
import { Field, Textarea } from "@/components/ui";
import { answerNpsAction } from "./actions";

const SCORES = Array.from({ length: 11 }, (_, i) => i);

export function AnswerForm({ token, clientName }: { token: string; clientName: string }) {
  const [state, action] = useServerAction(answerNpsAction);
  return (
    <ActionForm action={action} state={state} className="flex flex-col gap-6">
      <input type="hidden" name="token" value={token} />
      <fieldset>
        <legend className="mb-4 text-md leading-relaxed text-fg">
          De 0 a 10, quanto você recomendaria <strong className="font-semibold">{clientName}</strong> a um amigo ou
          colega?
        </legend>
        <div className="grid grid-cols-6 gap-1.5 sm:grid-cols-11">
          {SCORES.map((n) => (
            <label
              key={n}
              className="tabular flex h-11 cursor-pointer items-center justify-center rounded-sm border border-control font-mono text-md text-fg hover:bg-surface-2 has-checked:border-fg has-checked:bg-fg has-checked:text-bg has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent"
            >
              <input type="radio" name="score" value={n} required className="sr-only" />
              {n}
            </label>
          ))}
        </div>
        <div className="mt-1.5 flex justify-between text-sm text-muted" aria-hidden>
          <span>0: de jeito nenhum</span>
          <span>10: com certeza</span>
        </div>
      </fieldset>
      <Field label="O que pesou na sua nota? (opcional)" htmlFor="comment">
        <Textarea id="comment" name="comment" rows={4} maxLength={2000} />
      </Field>
      <FormMessage state={state} />
      <div>
        <SubmitButton pendingText="Enviando...">Enviar resposta</SubmitButton>
      </div>
    </ActionForm>
  );
}
