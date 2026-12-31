"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

/**
 * Explicação curta de uma sigla: aparece ao passar o mouse ou ao chegar com o
 * teclado, e o leitor de tela a lê como descrição. Se o conteúdo já é um link
 * ou botão, passe `focusable={false}` e `aria-describedby={id}` nele.
 */
export function Term({
  id,
  help,
  children,
  focusable = true,
}: {
  id: string;
  help: string;
  children: ReactNode;
  focusable?: boolean;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);

  const open = () => {
    const box = ref.current?.getBoundingClientRect();
    // Posição na janela: a tabela com rolagem lateral cortaria um elemento posicionado dentro dela.
    if (box) setAt({ top: box.bottom + 6, left: Math.max(8, Math.min(box.left, window.innerWidth - 268)) });
  };
  const close = () => setAt(null);

  useEffect(() => {
    if (!at) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    // Chegar com o Tab rola a página até a sigla: a dica acompanha em vez de sumir.
    const follow = () => {
      const box = ref.current?.getBoundingClientRect();
      if (!box || box.bottom < 0 || box.top > window.innerHeight) close();
      else open();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("scroll", follow, true);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", follow, true);
    };
  }, [at]);

  return (
    <span className="inline-flex" onMouseEnter={open} onMouseLeave={close} onFocus={open} onBlur={close}>
      <span
        ref={ref}
        tabIndex={focusable ? 0 : undefined}
        aria-describedby={focusable ? id : undefined}
        className="underline decoration-control decoration-dotted underline-offset-4"
      >
        {children}
      </span>
      <span
        id={id}
        role="tooltip"
        hidden={!at}
        style={at ?? undefined}
        className="fixed z-50 w-64 rounded-md border border-line bg-surface px-3 py-2 text-left text-sm font-normal tracking-normal whitespace-normal text-fg normal-case shadow-[0_4px_16px_rgb(0_0_0/0.35)]"
      >
        {help}
      </span>
    </span>
  );
}
