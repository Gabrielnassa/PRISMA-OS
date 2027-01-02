"use client";

import { useEffect, useState } from "react";
import { ActionForm, FormMessage, SubmitButton } from "@/components/form";
import { useToastAction } from "@/components/toast";
import { Field, Input, Textarea } from "@/components/ui";
import { TEXT_LIMITS } from "@/lib/creatives";
import { updateCreativeAction } from "../actions";
import { useUnsaved } from "./unsaved";

export function TextForm({
  creative: k,
}: {
  creative: {
    id: string;
    headline: string;
    primaryText: string;
    description: string;
    visual: string;
    motion: string;
  };
}) {
  const [state, action] = useToastAction(updateCreativeAction);
  const { setUnsaved } = useUnsaved();
  useEffect(() => {
    if (state.status === "ok") setUnsaved(false);
  }, [state, setUnsaved]);
  const [headline, setHeadline] = useState(k.headline);
  const [primaryText, setPrimaryText] = useState(k.primaryText);
  const [description, setDescription] = useState(k.description);
  const count = (value: string, max: number) =>
    value.length > max
      ? `${value.length} caracteres. Acima de ${max}, a Meta pode cortar.`
      : `${value.length} de ${max}`;
  return (
    <ActionForm action={action} state={state} onInput={() => setUnsaved(true)} className="flex flex-col gap-4">
      <input type="hidden" name="id" value={k.id} />
      <Field label="Texto principal" htmlFor="primaryText" hint={count(primaryText, TEXT_LIMITS.primaryText)}>
        <Textarea
          id="primaryText"
          name="primaryText"
          rows={7}
          required
          maxLength={3000}
          value={primaryText}
          onChange={(e) => setPrimaryText(e.target.value)}
        />
      </Field>
      <Field label="Título" htmlFor="headline" hint={count(headline, TEXT_LIMITS.headline)}>
        <Input
          id="headline"
          name="headline"
          required
          maxLength={255}
          value={headline}
          onChange={(e) => setHeadline(e.target.value)}
        />
      </Field>
      <Field label="Descrição (opcional)" htmlFor="description" hint={count(description, TEXT_LIMITS.description)}>
        <Input
          id="description"
          name="description"
          maxLength={255}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </Field>
      <Field label="O que a imagem mostra" htmlFor="visual" hint="A próxima imagem segue esta descrição, já salva.">
        <Textarea id="visual" name="visual" rows={5} required maxLength={3000} defaultValue={k.visual} />
      </Field>
      <Field label="Movimento do vídeo (opcional)" htmlFor="motion">
        <Textarea id="motion" name="motion" rows={3} maxLength={1500} defaultValue={k.motion} />
      </Field>
      {state.status === "error" ? <FormMessage state={state} /> : null}
      <div>
        <SubmitButton variant="secondary">Salvar</SubmitButton>
      </div>
    </ActionForm>
  );
}
