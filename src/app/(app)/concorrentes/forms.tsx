"use client";

import { ActionForm, FormMessage, SubmitButton } from "@/components/form";
import { useToastAction } from "@/components/toast";
import { Field, Input, Select, Textarea } from "@/components/ui";
import type { ActionState } from "@/server/actions";
import { addCompetitorAdAction, createCompetitorAction, updateCompetitorAction } from "./actions";

interface Values {
  name: string;
  instagram: string | null;
  website: string | null;
  notes: string;
}

function CompetitorFields({ state, values }: { state: ActionState; values?: Values }) {
  const errors = state.status === "error" ? state.fieldErrors : undefined;
  return (
    <>
      <Field label="Nome" htmlFor="conc-nome" error={errors?.name}>
        <Input id="conc-nome" name="name" defaultValue={values?.name} maxLength={120} required />
      </Field>
      <Field
        label="Instagram"
        htmlFor="conc-instagram"
        hint="Precisa ser conta comercial ou de criador."
        error={errors?.instagram ?? errors?.handle}
      >
        <Input
          id="conc-instagram"
          name="instagram"
          defaultValue={values?.instagram ? `@${values.instagram}` : ""}
          placeholder="@perfil"
          autoCapitalize="none"
          maxLength={200}
        />
      </Field>
      <Field label="Site (opcional)" htmlFor="conc-site" error={errors?.website}>
        <Input id="conc-site" name="website" type="url" defaultValue={values?.website ?? ""} placeholder="https://" />
      </Field>
      <Field label="Observações (opcional)" htmlFor="conc-notas" error={errors?.notes}>
        <Textarea
          id="conc-notas"
          name="notes"
          defaultValue={values?.notes}
          maxLength={2000}
          placeholder="Preço, promessa, público que atende"
        />
      </Field>
    </>
  );
}

export function NewCompetitorForm({
  clients,
  clientId,
}: {
  clients: Array<{ id: string; name: string }>;
  clientId: string;
}) {
  const [state, action] = useToastAction(createCompetitorAction);
  return (
    <ActionForm action={action} state={state} className="grid gap-3 p-4">
      <Field label="Cliente" htmlFor="conc-cliente">
        <Select id="conc-cliente" name="clientId" defaultValue={clientId} required>
          <option value="" disabled>
            Escolha...
          </option>
          {clients.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
      </Field>
      <CompetitorFields state={state} />
      <FormMessage state={state} />
      <div>
        <SubmitButton size="sm" pendingText="Lendo o perfil...">
          Cadastrar
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

export function EditCompetitorForm({ id, values }: { id: string; values: Values }) {
  const [state, action] = useToastAction(updateCompetitorAction);
  return (
    <ActionForm action={action} state={state} className="grid gap-3 p-4">
      <input type="hidden" name="id" value={id} />
      <CompetitorFields state={state} values={values} />
      <FormMessage state={state} />
      <div>
        <SubmitButton size="sm" variant="secondary" pendingText="Salvando...">
          Salvar
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

export function CompetitorAdForm({ id, today }: { id: string; today: string }) {
  const [state, action] = useToastAction(addCompetitorAdAction);
  const errors = state.status === "error" ? state.fieldErrors : undefined;
  return (
    <ActionForm action={action} state={state} resetOnSuccess className="grid gap-3 p-4 sm:grid-cols-2">
      <input type="hidden" name="id" value={id} />
      <Field label="O que o anúncio oferece" htmlFor="an-oferta" error={errors?.offer} className="sm:col-span-2">
        <Input
          id="an-oferta"
          name="offer"
          maxLength={500}
          placeholder="Avaliação grátis, vídeo com depoimento"
          required
        />
      </Field>
      <Field label="Link do anúncio (opcional)" htmlFor="an-link" error={errors?.url}>
        <Input id="an-link" name="url" type="url" placeholder="https://www.facebook.com/ads/library/?id=" />
      </Field>
      <Field label="Visto em" htmlFor="an-data" error={errors?.seenOn}>
        <Input id="an-data" name="seenOn" type="date" defaultValue={today} max={today} required />
      </Field>
      <div className="sm:col-span-2">
        <SubmitButton size="sm" variant="secondary" pendingText="Salvando...">
          Registrar anúncio
        </SubmitButton>
      </div>
    </ActionForm>
  );
}
