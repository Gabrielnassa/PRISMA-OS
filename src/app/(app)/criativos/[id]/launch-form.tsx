"use client";

import { ActionForm, FormMessage, SubmitButton } from "@/components/form";
import { useToastAction } from "@/components/toast";
import { Field, Input, Select } from "@/components/ui";
import type { LaunchOptions } from "@/server/services/ads-launches";
import { requestAdLaunchAction } from "../actions";

/** Leva o criativo aprovado para a Meta, num conjunto que já existe. Sempre pausado. */
export function LaunchForm({
  creativeId,
  name,
  options,
  canApply,
}: {
  creativeId: string;
  name: string;
  options: LaunchOptions;
  canApply: boolean;
}) {
  const [state, action] = useToastAction(requestAdLaunchAction);
  const errors = state.status === "error" ? state.fieldErrors : undefined;
  const groups = new Map<string, LaunchOptions["models"]>();
  for (const m of options.models) {
    const key = `${m.campaign}, ${m.adset}`;
    groups.set(key, [...(groups.get(key) ?? []), m]);
  }
  const files = [
    ["Deste criativo", options.files.filter((f) => f.fromCreative)],
    ["Da Mídia do cliente", options.files.filter((f) => !f.fromCreative)],
  ] as const;
  return (
    <ActionForm action={action} state={state} resetOnSuccess className="flex max-w-3xl flex-col gap-4">
      <input type="hidden" name="creativeId" value={creativeId} />
      <input type="hidden" name="op" value={canApply ? "apply" : "request"} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label="Anúncio modelo"
          htmlFor="subir-modelo"
          hint="O novo entra no mesmo conjunto, com a mesma Página, o mesmo botão e o mesmo destino."
          error={errors?.modelId}
        >
          <Select id="subir-modelo" name="modelId" defaultValue="" required>
            <option value="" disabled>
              Escolha...
            </option>
            {[...groups].map(([group, items]) => (
              <optgroup key={group} label={group}>
                {items.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                    {m.active ? "" : " (pausado)"}
                  </option>
                ))}
              </optgroup>
            ))}
          </Select>
        </Field>
        <Field label="Imagem ou vídeo" htmlFor="subir-arquivo" error={errors?.assetId}>
          <Select id="subir-arquivo" name="assetId" defaultValue={options.files[0]?.id ?? ""} required>
            {files.map(([group, items]) =>
              items.length ? (
                <optgroup key={group} label={group}>
                  {items.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.kind === "video" ? "Vídeo: " : ""}
                      {f.label}
                    </option>
                  ))}
                </optgroup>
              ) : null,
            )}
          </Select>
        </Field>
        <Field label="Nome do anúncio" htmlFor="subir-nome" error={errors?.name}>
          <Input id="subir-nome" name="name" defaultValue={name} maxLength={200} required />
        </Field>
        <Field
          label="Outro endereço (opcional)"
          htmlFor="subir-link"
          hint="Em branco, usa o do modelo."
          error={errors?.link}
        >
          <Input id="subir-link" name="link" type="url" placeholder="https://" maxLength={2000} />
        </Field>
      </div>
      {state.status === "error" ? <FormMessage state={state} /> : null}
      {errors?.rights ? (
        <label className="flex items-start gap-2 rounded-md border border-danger/40 p-3 text-base text-fg">
          <input type="checkbox" name="rightsConfirmed" className="mt-0.5" />
          <span>
            Anunciar mesmo sem autorização
            <span className="block text-sm text-muted">
              {errors.rights} A confirmação fica registrada com o seu nome.
            </span>
          </span>
        </label>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton size="sm" pendingText="Enviando...">
          {canApply ? "Criar na Meta, pausado" : "Pedir aprovação"}
        </SubmitButton>
        <span className="text-sm text-muted">
          {canApply
            ? "Não gasta nada até ser religado em Campanhas."
            : "A administração decide, e o anúncio entra pausado."}
        </span>
      </div>
    </ActionForm>
  );
}
