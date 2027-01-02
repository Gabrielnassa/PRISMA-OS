"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Button, Field, Input, Select, cx } from "./ui";
import { Icon } from "./icons";

type Result = { filename: string; id?: string; duplicate?: boolean; error?: string };

export function MediaUploader({
  clientId,
  maxMb,
  defaultKind = "image",
}: {
  clientId: string;
  maxMb: number;
  defaultKind?: string;
}) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<Result[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [over, setOver] = useState(false);

  const syncPicked = () => setPicked(Array.from(inputRef.current?.files ?? []).map((f) => f.name));

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    if (!inputRef.current?.files?.length) {
      setError("Selecione ao menos um arquivo.");
      return;
    }
    setBusy(true);
    setError(null);
    setResults([]);
    try {
      const res = await fetch("/api/media", { method: "POST", body: form }).catch(() => null);
      if (!res) throw new Error("Sem resposta do servidor. Confira a internet e envie de novo.");
      const json = await res.json().catch(() => null);
      if (!res.ok || !json)
        throw new Error(
          json?.error?.message ??
            (res.status === 413
              ? "O envio passou do tamanho que a hospedagem aceita. Mande menos arquivos por vez."
              : "O servidor não respondeu como esperado. Tente de novo em instantes."),
        );
      setResults(json.results);
      if (inputRef.current) inputRef.current.value = "";
      setPicked([]);
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="grid gap-4 p-5 md:grid-cols-[2fr_1fr_1fr_auto] md:items-end">
      <input type="hidden" name="clientId" value={clientId} />
      <Field label="Arquivos" htmlFor="files" hint={`PNG, JPEG, GIF, SVG, PDF, MP4 ou MOV, até ${maxMb} MB cada`}>
        {/* Área de soltar: arraste fotos e vídeos ou clique para escolher. */}
        <label
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            if (inputRef.current && e.dataTransfer.files.length) {
              inputRef.current.files = e.dataTransfer.files;
              syncPicked();
            }
          }}
          className={cx(
            "flex min-h-[76px] cursor-pointer flex-col items-center justify-center gap-1 rounded-md border border-dashed px-4 py-3 text-center text-base transition-colors has-[:focus-visible]:border-accent",
            over ? "border-accent bg-accent/5 text-fg" : "border-control text-muted hover:border-control",
          )}
        >
          <input
            ref={inputRef}
            id="files"
            name="files"
            type="file"
            multiple
            onChange={syncPicked}
            accept="image/png,image/jpeg,image/gif,image/svg+xml,application/pdf,video/mp4,video/quicktime"
            className="sr-only"
          />
          {picked.length ? (
            <span className="text-fg">
              {picked.length === 1 ? picked[0] : `${picked.length} arquivos selecionados`}
            </span>
          ) : (
            <>
              <span className="font-medium text-fg">Arraste fotos e vídeos aqui</span>
              <span className="text-muted">ou clique para escolher</span>
            </>
          )}
        </label>
      </Field>
      <Field label="Tipo" htmlFor="kind">
        <Select id="kind" name="kind" defaultValue={defaultKind}>
          <option value="image">Imagem</option>
          <option value="logo">Logotipo</option>
          <option value="document">Documento</option>
          <option value="video">Vídeo</option>
          <option value="other">Outro</option>
        </Select>
      </Field>
      <Field label="Descrição (texto alternativo)" htmlFor="altText">
        <Input id="altText" name="altText" maxLength={500} placeholder="O que aparece na imagem" />
      </Field>
      <Button type="submit" disabled={busy}>
        <Icon.upload /> {busy ? "Enviando..." : "Enviar"}
      </Button>
      <div className="md:col-span-4">
        <Field
          label="Origem / licença"
          htmlFor="licenseNote"
          hint="Ex.: foto própria do cliente, banco licenciado (nº da licença)."
        >
          <Input id="licenseNote" name="licenseNote" maxLength={500} />
        </Field>
      </div>
      {error ? (
        <p role="alert" className="text-base text-danger md:col-span-4">
          {error}
        </p>
      ) : null}
      {results.length ? (
        <ul className="space-y-1 text-base md:col-span-4" role="status">
          {results.map((r) => (
            <li key={r.filename} className={r.error ? "text-danger" : "text-ok"}>
              {r.filename}: {r.error ?? (r.duplicate ? "já estava na biblioteca" : "enviado")}
            </li>
          ))}
        </ul>
      ) : null}
    </form>
  );
}
