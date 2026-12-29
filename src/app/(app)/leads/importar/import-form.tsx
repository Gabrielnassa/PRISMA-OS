"use client";

import { useActionState, useState } from "react";
import { ActionForm, FormMessage, SubmitButton } from "@/components/form";
import { Alert, Dot, Field, Input, Select, Table, Td, Th } from "@/components/ui";
import { STAGE_LABELS } from "@/lib/leads/stages";
import { plural } from "@/lib/text";
import type { ActionState } from "@/server/actions";
import type { ImportPreview } from "@/server/services/lead-csv";
import { importLeadsAction } from "../actions";

export function ImportForm({
  clients,
  clientId,
  columns,
}: {
  clients: Array<{ id: string; name: string }>;
  clientId: string;
  columns: string[];
}) {
  const [state, action] = useActionState(importLeadsAction, { status: "idle" } as ActionState<ImportPreview>);
  // A conferência vale para o arquivo e o cliente daquele envio; trocar um deles pede outra.
  const [changedAfter, setChangedAfter] = useState<ActionState<ImportPreview> | null>(null);
  const preview = state.status === "ok" && changedAfter !== state ? state.data : undefined;
  return (
    <ActionForm action={action} state={state} className="flex flex-col gap-5">
      <div className="grid max-w-3xl gap-4 sm:grid-cols-2" onChange={() => setChangedAfter(state)}>
        <Field label="Cliente" htmlFor="i-client">
          <Select id="i-client" name="clientId" defaultValue={clientId} required>
            <option value="">Escolha</option>
            {clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Arquivo CSV" htmlFor="i-file" hint="Do Excel: Salvar como, CSV UTF-8.">
          <Input
            id="i-file"
            name="file"
            type="file"
            accept=".csv,text/csv,text/plain"
            required
            className="border-0 px-0"
          />
        </Field>
        <p className="text-sm text-muted sm:col-span-2">
          Colunas aceitas: {columns.join(", ")}. O arquivo de “Exportar CSV” já sai neste formato. Importe só contatos
          que autorizaram o cliente a falar com eles.
        </p>
      </div>
      {state.status === "error" ? (
        <div className="max-w-3xl">
          <FormMessage state={state} />
        </div>
      ) : null}
      {preview ? (
        <section aria-label="Conferência do arquivo" className="flex flex-col gap-3">
          <Alert tone={preview.valid === preview.total ? "success" : "warning"} title="Conferência">
            {plural(preview.valid, "linha pronta", "linhas prontas")} de {preview.total.toLocaleString("pt-BR")}.
            {preview.valid < preview.total ? " As linhas com erro ficam de fora." : ""}
            {preview.ignored.length ? ` Colunas ignoradas: ${preview.ignored.join(", ")}.` : ""}
          </Alert>
          <Table>
            <thead>
              <tr>
                <Th className="text-right">Linha</Th>
                <Th>Situação</Th>
                <Th>Nome</Th>
                <Th>E-mail</Th>
                <Th>Telefone</Th>
                <Th>Etapa</Th>
              </tr>
            </thead>
            <tbody>
              {preview.rows.map((r) => (
                <tr key={r.line}>
                  <Td className="tabular text-right font-mono text-muted">{r.line}</Td>
                  <Td>
                    {r.errors.length ? (
                      <Dot tone="danger">{r.errors.join("; ")}</Dot>
                    ) : (
                      <Dot tone="success">Pronta</Dot>
                    )}
                  </Td>
                  <Td>{r.name || "—"}</Td>
                  <Td>{r.email || "—"}</Td>
                  <Td className="whitespace-nowrap">{r.phone || "—"}</Td>
                  <Td>{STAGE_LABELS[r.stage]}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
          {preview.hidden ? (
            <p className="text-sm text-muted">
              Mais {plural(preview.hidden, "linha não mostrada", "linhas não mostradas")} aqui.
            </p>
          ) : null}
        </section>
      ) : null}
      <div>
        {preview?.valid ? (
          <SubmitButton name="op" value="import" pendingText="Importando...">
            Importar {plural(preview.valid, "lead", "leads")}
          </SubmitButton>
        ) : (
          <SubmitButton name="op" value="preview" pendingText="Conferindo...">
            Conferir arquivo
          </SubmitButton>
        )}
      </div>
    </ActionForm>
  );
}
