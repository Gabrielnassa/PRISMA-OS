"use client";

import { useState } from "react";
import { CopyButton } from "@/components/copy-button";
import { Field, Input, Select } from "@/components/ui";
import { SOURCE_LABELS, sourceFromUtm } from "@/lib/leads/sources";
import { buildUtmUrl } from "@/lib/leads/utm";

/** Meio e origem prontos para os canais mais usados; dá para editar depois. */
const PRESETS = [
  ["Anúncio na Meta", "facebook", "cpc"],
  ["Anúncio no Google", "google", "cpc"],
  ["Instagram (post ou bio)", "instagram", "social"],
  ["WhatsApp", "whatsapp", "whatsapp"],
  ["E-mail", "newsletter", "email"],
  ["Influenciador ou imprensa", "parceiro", "pr"],
] as const;

export function UtmBuilder({ pages }: { pages: Array<{ id: string; name: string; url: string }> }) {
  const [f, setF] = useState({ url: "", source: "facebook", medium: "cpc", campaign: "", content: "", term: "" });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((v) => ({ ...v, [k]: e.target.value }));
  const r = buildUtmUrl(f);
  // Só mostra erro de campo já mexido; antes disso, uma frase do que falta.
  const started = f.url !== "" || f.campaign !== "";
  return (
    <div className="grid gap-4 p-4 sm:grid-cols-2 lg:grid-cols-3">
      <Field label="Canal" htmlFor="u-preset">
        <Select
          id="u-preset"
          defaultValue="0"
          onChange={(e) => {
            const p = PRESETS[Number(e.target.value)];
            if (p) setF((v) => ({ ...v, source: p[1], medium: p[2] }));
          }}
        >
          {PRESETS.map(([label], i) => (
            <option key={label} value={i}>
              {label}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Endereço da página" htmlFor="u-url" className="lg:col-span-2">
        <Input
          id="u-url"
          value={f.url}
          onChange={set("url")}
          list="u-pages"
          placeholder="https://site.com.br/oferta"
          autoComplete="off"
        />
        <datalist id="u-pages">
          {pages.map((p) => (
            <option key={p.id} value={p.url}>
              {p.name}
            </option>
          ))}
        </datalist>
      </Field>
      <Field label="Campanha" htmlFor="u-campaign" hint="utm_campaign">
        <Input id="u-campaign" value={f.campaign} onChange={set("campaign")} placeholder="verao-2027" />
      </Field>
      <Field label="Origem" htmlFor="u-source" hint="utm_source">
        <Input id="u-source" value={f.source} onChange={set("source")} />
      </Field>
      <Field label="Meio" htmlFor="u-medium" hint="utm_medium">
        <Input id="u-medium" value={f.medium} onChange={set("medium")} />
      </Field>
      <Field label="Criativo (opcional)" htmlFor="u-content" hint="utm_content: qual anúncio ou botão">
        <Input id="u-content" value={f.content} onChange={set("content")} />
      </Field>
      <Field label="Termo (opcional)" htmlFor="u-term" hint="utm_term: palavra-chave, em busca paga">
        <Input id="u-term" value={f.term} onChange={set("term")} />
      </Field>
      <div className="sm:col-span-2 lg:col-span-3" aria-live="polite">
        {r.ok ? (
          <div className="flex flex-wrap items-start gap-3">
            <output className="min-w-0 flex-1 rounded-sm border border-line bg-surface px-3 py-1.5 font-mono text-sm break-all text-fg">
              {r.url}
            </output>
            <CopyButton text={r.url} label="Copiar link" />
            <p className="w-full text-sm text-muted">
              O lead entra com a origem “{SOURCE_LABELS[sourceFromUtm(f.source, f.medium)]}”.
            </p>
          </div>
        ) : (
          <p className={started ? "text-base text-fg" : "text-base text-muted"}>
            {started ? r.error : "Informe o endereço e a campanha para gerar o link."}
          </p>
        )}
      </div>
    </div>
  );
}
