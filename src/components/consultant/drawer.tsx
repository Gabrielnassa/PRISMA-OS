"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ConsultantView } from "@/server/services/consultant";
import type { Tone } from "@/lib/consultant/findings";
import { Icon } from "../icons";
import { buttonClass, cx } from "../ui";
import { Conversation } from "./conversation";
import { FindingList } from "./findings";
import { Listen } from "./listen";

type Loaded = {
  view: ConsultantView | null;
  clients: Array<{ clientId: string; clientName: string; counts: Record<Tone, number> }> | null;
};

export const openConsultant = () => window.dispatchEvent(new Event("prisma:consultor"));

/** Painel do Consultor sobre a tela aberta. Sem cliente na tela, pergunta de qual falar. */
export function ConsultantDrawer() {
  const ref = useRef<HTMLDialogElement>(null);
  const pathname = usePathname();
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (path: string) => {
    setData(null);
    setError(null);
    try {
      const res = await fetch(`/api/consultor?caminho=${encodeURIComponent(path)}`);
      const json = (await res.json()) as Loaded & { error?: { message?: string } | string };
      if (!res.ok) {
        const e = json.error;
        setError((typeof e === "string" ? e : e?.message) ?? "Não deu para abrir o Consultor.");
      } else setData(json);
    } catch {
      setError("Sem conexão. Tente de novo.");
    }
  }, []);

  useEffect(() => {
    const onOpen = () => {
      if (!ref.current || ref.current.open) return;
      ref.current.showModal();
      void load(window.location.pathname + window.location.search);
    };
    window.addEventListener("prisma:consultor", onOpen);
    return () => window.removeEventListener("prisma:consultor", onOpen);
  }, [load]);

  // Um link do painel leva a outra tela: o painel sai da frente.
  useEffect(() => ref.current?.close(), [pathname]);

  const setView = useCallback((view: ConsultantView) => setData({ view, clients: null }), []);
  const view = data?.view;
  return (
    <dialog
      ref={ref}
      aria-label="Consultor"
      onClick={(e) => e.target === ref.current && ref.current.close()}
      onClose={() => setData(null)}
      className="m-0 ml-auto h-dvh max-h-dvh w-[min(560px,100vw)] max-w-none overflow-hidden border-l border-line bg-bg p-0 text-base text-fg shadow-[0_16px_48px_rgb(0_0_0/0.4)] backdrop:bg-black/50"
    >
      <div className="flex h-full flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-4">
          <h2 className="min-w-0 flex-1 truncate text-md font-semibold">
            Consultor{view ? <span className="font-normal text-muted"> / {view.clientName}</span> : null}
          </h2>
          {view ? (
            <Link href={`/consultor?cliente=${view.clientId}`} className={buttonClass("ghost", "sm")}>
              Abrir em tela cheia
            </Link>
          ) : null}
          <button
            type="button"
            onClick={() => ref.current?.close()}
            aria-label="Fechar"
            className="inline-flex size-8 items-center justify-center rounded-sm text-muted hover:bg-surface-2 hover:text-fg max-md:size-11"
          >
            <Icon.close />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
          {error ? (
            <p role="alert" className="text-danger">
              {error}
            </p>
          ) : !data ? (
            <p role="status" className="text-muted">
              Olhando os dados…
            </p>
          ) : view ? (
            <div className="flex flex-col gap-6">
              <div className="flex items-start justify-between gap-3">
                <p className="text-md">{view.opening}</p>
                <Listen text={speech(view)} />
              </div>
              <FindingList findings={view.findings} />
              <Conversation key={view.clientId} view={view} onView={setView} />
            </div>
          ) : data.clients?.length ? (
            <>
              <p className="mb-3 text-muted">Esta tela não é de um cliente. De qual você quer falar?</p>
              <ul className="border-t border-line">
                {data.clients.map((c) => (
                  <li key={c.clientId} className="border-b border-line">
                    <button
                      type="button"
                      onClick={() => load(`/clientes/${c.clientId}`)}
                      className="flex min-h-10 w-full items-center justify-between gap-3 text-left hover:bg-surface-2 max-md:min-h-11"
                    >
                      <span className="truncate font-medium">{c.clientName}</span>
                      <span className="shrink-0 text-sm text-muted">{countsLabel(c.counts)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="text-muted">Nenhum cliente cadastrado ainda.</p>
          )}
        </div>
      </div>
    </dialog>
  );
}

export const countsLabel = (c: Record<Tone, number>) =>
  c.ruim || c.melhorar
    ? [c.ruim ? `${c.ruim} ${c.ruim === 1 ? "ruim" : "ruins"}` : "", c.melhorar ? `${c.melhorar} a melhorar` : ""]
        .filter(Boolean)
        .join(", ")
    : "em dia";

/** O que o botão Ouvir lê: a abertura e os pontos, com o próximo passo de cada um. */
export const speech = (v: Pick<ConsultantView, "opening" | "findings">) =>
  [v.opening, ...v.findings.slice(0, 6).map((f) => `${f.title}. ${f.detail} ${f.action}`)].join("\n");

export function ConsultantButton({ className }: { className?: string }) {
  return (
    <button
      type="button"
      onClick={openConsultant}
      className={cx(
        "flex h-9 w-full items-center gap-2.5 rounded-sm border border-line px-3 text-base text-muted hover:text-fg",
        className,
      )}
    >
      <Icon.consultant width={15} height={15} />
      <span className="flex-1 text-left whitespace-nowrap">O que melhorar?</span>
    </button>
  );
}
