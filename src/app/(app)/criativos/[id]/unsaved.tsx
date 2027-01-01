"use client";

import { createContext, use, useState, type ReactNode } from "react";

const Unsaved = createContext<{ unsaved: boolean; setUnsaved: (v: boolean) => void }>({
  unsaved: false,
  setUnsaved: () => {},
});

/** O formulário do texto e o botão Aprovar ficam longe um do outro: aqui um sabe do outro. */
export function UnsavedProvider({ children }: { children: ReactNode }) {
  const [unsaved, setUnsaved] = useState(false);
  return <Unsaved value={{ unsaved, setUnsaved }}>{children}</Unsaved>;
}

export const useUnsaved = () => use(Unsaved);

/** Aprovar vale para o texto salvo; com mudança pendente, pede para salvar antes. */
export function WhenSaved({ children }: { children: ReactNode }) {
  return useUnsaved().unsaved ? (
    <p role="status" className="max-w-48 text-sm text-muted">
      Salve o texto antes de aprovar.
    </p>
  ) : (
    children
  );
}
