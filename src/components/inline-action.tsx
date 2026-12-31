"use client";

import type { ActionState } from "@/server/actions";
import { ActionForm, useFormPending } from "./form";
import { Button, cx } from "./ui";
import { useToastAction } from "./toast";

function InlineButton({
  label,
  pendingText,
  tone,
  asButton,
}: {
  label: string;
  pendingText: string;
  tone: "neutral" | "danger";
  asButton: boolean;
}) {
  const pending = useFormPending();
  if (asButton)
    return (
      <Button
        type="submit"
        size="sm"
        variant={tone === "danger" ? "danger" : "secondary"}
        disabled={pending}
        aria-busy={pending}
      >
        {pending ? pendingText : label}
      </Button>
    );
  return (
    <button
      type="submit"
      disabled={pending}
      aria-busy={pending}
      className={cx(
        "text-sm hover:underline disabled:cursor-wait disabled:opacity-60",
        tone === "danger" ? "text-danger" : "text-muted hover:text-fg",
      )}
    >
      {pending ? pendingText : label}
    </button>
  );
}

/**
 * Botão de ação em linha (remover, arquivar, restaurar...). Erros esperados
 * aparecem ao lado do botão, sem trocar a página pela tela de erro, e ações
 * irreversíveis pedem confirmação.
 */
export function InlineAction({
  action,
  fields,
  label,
  pendingText,
  confirmMessage,
  tone = "neutral",
  asButton = false,
  className,
}: {
  action: (prev: ActionState, form: FormData) => Promise<ActionState>;
  fields: Record<string, string>;
  label: string;
  pendingText?: string;
  confirmMessage?: string;
  tone?: "neutral" | "danger";
  /** Botão com moldura, para a decisão principal da linha (padrão: link discreto). */
  asButton?: boolean;
  className?: string;
}) {
  const [state, dispatch] = useToastAction(action);
  return (
    <ActionForm
      action={dispatch}
      state={state}
      confirmMessage={confirmMessage}
      confirmLabel={label}
      danger={tone === "danger"}
      className={className}
    >
      {Object.entries(fields).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <InlineButton label={label} pendingText={pendingText ?? "Aguarde..."} tone={tone} asButton={asButton} />
      {state.status === "error" ? (
        <p role="alert" className="mt-1 text-sm text-danger">
          {state.message}
        </p>
      ) : null}
    </ActionForm>
  );
}
