"use client";

import { ActionForm, FormMessage, SubmitButton } from "./form";
import { useToastAction } from "./toast";
import { setPeopleAction } from "@/app/(app)/parcerias/actions";

/** Marca quem aparece numa peça ou num arquivo, entre as parcerias do cliente. */
export function PeopleForm({
  target,
  options,
  selected,
}: {
  target: { contentId: string } | { mediaAssetId: string };
  options: Array<{ id: string; name: string }>;
  selected: string[];
}) {
  const [state, action] = useToastAction(setPeopleAction);
  const [name, id] = "contentId" in target ? ["contentId", target.contentId] : ["mediaAssetId", target.mediaAssetId];
  return (
    <ActionForm action={action} state={state} className="flex flex-col gap-2">
      <input type="hidden" name={name} value={id} />
      <div className="flex max-h-48 flex-col gap-1 overflow-y-auto">
        {options.map((o) => (
          <label key={o.id} className="flex min-w-0 items-center gap-2 text-base text-fg">
            <input type="checkbox" name="partnerIds" value={o.id} defaultChecked={selected.includes(o.id)} />
            <span className="truncate">{o.name}</span>
          </label>
        ))}
      </div>
      <FormMessage state={state.status === "error" ? state : { status: "idle" }} />
      <div>
        <SubmitButton variant="secondary" size="sm">
          Salvar
        </SubmitButton>
      </div>
    </ActionForm>
  );
}
