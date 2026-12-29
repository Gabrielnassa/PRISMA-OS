"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Atualiza a página sozinha enquanto uma leitura está em andamento (só com a aba visível). */
export function AutoRefresh({ seconds = 10 }: { seconds?: number }) {
  const router = useRouter();
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, seconds * 1000);
    return () => clearInterval(timer);
  }, [router, seconds]);
  return null;
}
