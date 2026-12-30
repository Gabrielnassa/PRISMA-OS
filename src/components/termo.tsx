"use client";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { glossaryTerm } from "@/lib/glossary";

/**
 * Termo do glossário com a definição ao passar o mouse, focar ou tocar:
 *
 *   <Termo id="cac">CAC</Termo>
 *
 * A dica usa a camada superior do navegador (Popover API), então não é cortada
 * por tabelas com rolagem. Esc fecha; o mouse pode entrar na dica sem que ela
 * suma. Um `id` fora do glossário mostra só o texto.
 */
export function Termo({ id, children }: { id: string; children?: ReactNode }) {
  const term = glossaryTerm(id);
  const tip = useId();
  const button = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLSpanElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [open, setOpen] = useState(false);

  const show = useCallback(() => {
    clearTimeout(timer.current);
    setOpen(true);
  }, []);
  const hide = useCallback(() => {
    clearTimeout(timer.current);
    setOpen(false);
  }, []);
  const hideSoon = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (document.activeElement !== button.current) setOpen(false);
    }, 150);
  }, []);

  useEffect(() => () => clearTimeout(timer.current), []);

  useEffect(() => {
    const p = pop.current;
    const b = button.current;
    if (!open || !p || !b) return;
    p.showPopover?.();
    const place = () => {
      const r = b.getBoundingClientRect();
      const w = p.offsetWidth;
      const h = p.offsetHeight;
      p.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - w - 8))}px`;
      p.style.top = `${r.bottom + 6 + h > window.innerHeight && r.top - h - 6 > 0 ? r.top - h - 6 : r.bottom + 6}px`;
    };
    // Chegar com o Tab rola a página até o termo: a dica acompanha em vez de sumir.
    const onScroll = () => {
      const r = b.getBoundingClientRect();
      if (r.bottom < 0 || r.top > window.innerHeight) hide();
      else place();
    };
    place();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && hide();
    const onPointer = (e: PointerEvent) => {
      if (!b.contains(e.target as Node) && !p.contains(e.target as Node)) hide();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", hide);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", hide);
      if (p.isConnected) p.hidePopover?.();
    };
  }, [open, hide]);

  if (!term) return <>{children ?? id}</>;
  return (
    <>
      <button
        ref={button}
        type="button"
        aria-describedby={tip}
        onClick={show}
        onFocus={show}
        onBlur={hide}
        onMouseEnter={show}
        onMouseLeave={hideSoon}
        className="cursor-help rounded-sm text-left tracking-[inherit] text-inherit [text-transform:inherit] underline decoration-control decoration-dotted underline-offset-4 [font:inherit] hover:decoration-fg"
      >
        {children ?? term.sigla}
      </button>
      <span
        ref={pop}
        id={tip}
        role="tooltip"
        popover="manual"
        onMouseEnter={show}
        onMouseLeave={hideSoon}
        className="fixed m-0 w-80 max-w-[calc(100vw-16px)] rounded-md border border-line bg-surface p-3 text-left text-sm font-normal tracking-normal whitespace-normal text-muted normal-case shadow-[0_4px_16px_rgb(0_0_0/0.25)]"
      >
        <span className="block font-medium text-fg">
          {term.name === term.sigla ? term.sigla : `${term.sigla}: ${term.name}`}
        </span>
        <span className="mt-1 block">{term.definition}</span>
        {term.formula ? <span className="mt-1.5 block text-fg">Conta: {term.formula}.</span> : null}
      </span>
    </>
  );
}
