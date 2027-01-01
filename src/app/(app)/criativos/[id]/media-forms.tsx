"use client";

import Link from "next/link";
import { useState } from "react";
import { ActionForm, FormMessage, SubmitButton } from "@/components/form";
import { useToastAction } from "@/components/toast";
import { Field, Select, cx } from "@/components/ui";
import { RATIOS, RATIO_LABELS, VIDEO_MODEL, VIDEO_SECONDS, formatEstimate, type ImageModel } from "@/lib/creatives";
import { attachImageAction, requestMediaAction } from "../actions";

const MAX_PHOTOS = 3;

/** Imagem pronta, da biblioteca do cliente, sem gerar nada. */
export function AttachForm({
  creativeId,
  clientId,
  photos,
}: {
  creativeId: string;
  clientId: string;
  photos: Array<{ id: string; label: string }>;
}) {
  const [state, action] = useToastAction(attachImageAction);
  const upload = (
    <Link href={`/clientes/${clientId}?aba=arquivos`} className="text-accent underline">
      Enviar imagem
    </Link>
  );
  if (!photos.length)
    return (
      <p className="mb-6 text-base text-muted">
        Para usar uma imagem pronta, envie em JPG ou PNG nos arquivos do cliente. {upload}
      </p>
    );
  return (
    <details className="mb-6">
      <summary className="cursor-pointer text-base text-accent hover:underline">Usar imagem da biblioteca</summary>
      <ActionForm action={action} state={state} className="mt-3 flex flex-col gap-3">
        <input type="hidden" name="id" value={creativeId} />
        <fieldset>
          <legend className="sr-only">Imagem da biblioteca</legend>
          <div className="grid grid-cols-4 gap-2 sm:grid-cols-6">
            {photos.map((p) => (
              <label
                key={p.id}
                className="relative cursor-pointer overflow-hidden rounded-md border-2 border-transparent has-[:checked]:border-accent has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent"
              >
                <input
                  type="radio"
                  name="assetId"
                  value={p.id}
                  required
                  aria-label={p.label}
                  className="absolute inset-0 z-10 cursor-pointer appearance-none opacity-0"
                />
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={`/api/media/${p.id}`}
                  alt=""
                  loading="lazy"
                  className="aspect-square w-full bg-surface object-cover"
                />
              </label>
            ))}
          </div>
        </fieldset>
        {state.status === "error" ? <FormMessage state={state} /> : null}
        <div className="flex flex-wrap items-center gap-3 text-base">
          <SubmitButton size="sm" variant="secondary">
            Usar esta imagem
          </SubmitButton>
          {upload}
        </div>
      </ActionForm>
    </details>
  );
}

export function ImageForm({
  creativeId,
  models,
  isDemo,
  photos,
}: {
  creativeId: string;
  models: ImageModel[];
  isDemo: boolean;
  photos: Array<{ id: string; label: string }>;
}) {
  const [state, action] = useToastAction(requestMediaAction);
  const [chosen, setChosen] = useState<string[]>([]);
  const [model, setModel] = useState(models[0]?.model ?? "");
  if (!isDemo && !models.length)
    return (
      <p className="max-w-prose text-base text-muted">
        Para gerar imagens, a administração conecta o Gemini ou o ChatGPT em Integrações, com uma chave paga. A chave
        gratuita do Gemini não gera imagens.
      </p>
    );
  const price = models.find((m) => m.model === model)?.usdEach;
  return (
    <ActionForm action={action} state={state} className="flex flex-col gap-4">
      <input type="hidden" name="id" value={creativeId} />
      <input type="hidden" name="kind" value="image" />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Formato da imagem" htmlFor="ratio">
          <Select id="ratio" name="ratio" defaultValue={RATIOS[0]}>
            {RATIOS.map((r) => (
              <option key={r} value={r}>
                {RATIO_LABELS[r]}
              </option>
            ))}
          </Select>
        </Field>
        {models.length > 1 ? (
          <Field label="IA" htmlFor="model">
            <Select id="model" name="model" value={model} onChange={(e) => setModel(e.target.value)}>
              {models.map((m) => (
                <option key={m.model} value={m.model}>
                  {m.label}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
      </div>
      {photos.length ? (
        <details>
          <summary className="cursor-pointer text-base text-accent hover:underline">
            Usar fotos do cliente como referência
            {chosen.length ? ` (${chosen.length} de ${MAX_PHOTOS})` : ""}
          </summary>
          <fieldset className="mt-3">
            <legend className="mb-2 text-sm text-muted">
              Escolha até {MAX_PHOTOS}. A IA mantém o produto como aparece nelas.
            </legend>
            <div className="grid grid-cols-4 gap-2 sm:grid-cols-6">
              {photos.map((p) => {
                const on = chosen.includes(p.id);
                return (
                  <label
                    key={p.id}
                    className={cx(
                      "relative cursor-pointer overflow-hidden rounded-md border-2 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent",
                      on ? "border-accent" : "border-transparent",
                    )}
                  >
                    <input
                      type="checkbox"
                      name="referenceIds"
                      value={p.id}
                      checked={on}
                      disabled={!on && chosen.length >= MAX_PHOTOS}
                      onChange={() => setChosen((s) => (on ? s.filter((x) => x !== p.id) : [...s, p.id]))}
                      aria-label={p.label}
                      className="absolute inset-0 z-10 cursor-pointer appearance-none opacity-0"
                    />
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={`/api/media/${p.id}`}
                      alt=""
                      loading="lazy"
                      className="aspect-square w-full bg-surface object-cover"
                    />
                  </label>
                );
              })}
            </div>
          </fieldset>
        </details>
      ) : null}
      {state.status === "error" ? <FormMessage state={state} /> : null}
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pendingText="Pedindo...">Gerar imagem</SubmitButton>
        <span className="text-sm text-muted">
          {isDemo ? "Imagem de demonstração, sem custo" : price ? `Custa ${formatEstimate(price)}` : ""}
        </span>
      </div>
    </ActionForm>
  );
}

export function VideoForm({
  creativeId,
  ready,
  sources,
}: {
  creativeId: string;
  ready: boolean;
  sources: Array<{ id: string; label: string }>;
}) {
  const [state, action] = useToastAction(requestMediaAction);
  const [seconds, setSeconds] = useState<number>(VIDEO_SECONDS[1]);
  if (!ready || !sources.length)
    return (
      <p className="max-w-prose border-t border-line pt-4 text-base text-muted">
        {ready
          ? "Para fazer um vídeo, gere primeiro uma imagem em Stories e Reels (9:16)."
          : "O vídeo usa o Gemini, com chave paga conectada em Integrações."}
      </p>
    );
  return (
    <ActionForm action={action} state={state} className="flex flex-col gap-4 border-t border-line pt-4">
      <input type="hidden" name="id" value={creativeId} />
      <input type="hidden" name="kind" value="video" />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Imagem que vira vídeo" htmlFor="sourceId">
          <Select id="sourceId" name="sourceId">
            {sources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Duração" htmlFor="seconds">
          <Select id="seconds" name="seconds" value={seconds} onChange={(e) => setSeconds(Number(e.target.value))}>
            {VIDEO_SECONDS.map((s) => (
              <option key={s} value={s}>
                {s} segundos
              </option>
            ))}
          </Select>
        </Field>
      </div>
      {state.status === "error" ? <FormMessage state={state} /> : null}
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton variant="secondary" pendingText="Pedindo...">
          Gerar vídeo
        </SubmitButton>
        <span className="text-sm text-muted">Custa {formatEstimate(seconds * VIDEO_MODEL.usdPerSecond)}</span>
      </div>
    </ActionForm>
  );
}
