"use client";

import Form from "next/form";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, type ReactNode } from "react";

/** Campo que disparou o filtro: volta a ter o foco depois que a lista atualiza. */
let refocus: string | null = null;

interface Props {
  action: string;
  className?: string;
  label?: string;
  role?: "search";
  children: ReactNode;
}

/**
 * Filtros de uma lista. Escolher numa lista já aplica; texto aplica com Enter
 * ou no botão, quando houver. Os campos acompanham o endereço (voltar no
 * navegador, limpar filtros).
 */
export function FilterForm(props: Props) {
  return <Fields key={useSearchParams().toString()} {...props} />;
}

function Fields({ action, className, label, role, children }: Props) {
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const field = refocus && ref.current?.elements.namedItem(refocus);
    refocus = null;
    if (field instanceof HTMLElement) field.focus();
  }, []);
  return (
    <Form
      ref={ref}
      action={action}
      role={role}
      aria-label={label}
      className={className}
      scroll={false}
      onChange={(e) => {
        const field = e.target as EventTarget;
        if (!(field instanceof HTMLSelectElement)) return;
        refocus = field.name;
        e.currentTarget.requestSubmit();
      }}
    >
      {children}
    </Form>
  );
}
