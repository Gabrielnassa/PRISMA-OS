"use client";

import { ActionForm, FormMessage, SubmitButton } from "@/components/form";
import { useToastAction } from "@/components/toast";
import { Field, Select } from "@/components/ui";
import { linkSiteAction } from "./actions";

export function LinkSiteForm({
  clients,
  sites,
}: {
  clients: Array<{ id: string; name: string }>;
  sites: Array<{ url: string; name: string }>;
}) {
  const [state, action] = useToastAction(linkSiteAction);
  return (
    <ActionForm action={action} state={state} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Cliente" htmlFor="seo-cliente" className="w-full sm:max-w-64">
          <Select id="seo-cliente" name="clientId" defaultValue="" required>
            <option value="" disabled>
              Escolha o cliente...
            </option>
            {clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Site no Search Console" htmlFor="seo-site" className="w-full sm:max-w-80">
          <Select id="seo-site" name="siteUrl" defaultValue="" required>
            <option value="" disabled>
              Escolha o site...
            </option>
            {sites.map((s) => (
              <option key={s.url} value={s.url}>
                {s.name}
              </option>
            ))}
          </Select>
        </Field>
        <SubmitButton pendingText="Ligando...">Ligar site</SubmitButton>
      </div>
      {state.status === "error" ? <FormMessage state={state} /> : null}
    </ActionForm>
  );
}
