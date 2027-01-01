"use client";

import { Button } from "./ui";

export function PrintButton() {
  return (
    <Button type="button" size="sm" variant="secondary" onClick={() => window.print()}>
      Imprimir ou salvar PDF
    </Button>
  );
}
