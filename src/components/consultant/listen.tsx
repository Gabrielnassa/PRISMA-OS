"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { buttonClass } from "../ui";

const none = () => () => {};

/** Lê o texto em voz alta com a voz do próprio navegador (nada sai do aparelho). Some onde não há suporte. */
export function Listen({ text, label = "Ouvir" }: { text: string; label?: string }) {
  const supported = useSyncExternalStore(
    none,
    () => "speechSynthesis" in window,
    () => false,
  );
  const [speaking, setSpeaking] = useState(false);
  useEffect(
    () => () => {
      if (speaking) window.speechSynthesis.cancel();
    },
    [speaking],
  );
  if (!supported) return null;
  function toggle() {
    const synth = window.speechSynthesis;
    synth.cancel();
    if (speaking) return setSpeaking(false);
    const voice = synth.getVoices().find((v) => v.lang.replace("_", "-").toLowerCase() === "pt-br");
    // Uma frase por vez: alguns navegadores cortam falas longas no meio.
    const parts = text.match(/[^.!?\n]+[.!?]*/g)?.filter((p) => p.trim()) ?? [];
    parts.forEach((part, i) => {
      const u = new SpeechSynthesisUtterance(part.trim());
      u.lang = "pt-BR";
      if (voice) u.voice = voice;
      if (i === parts.length - 1) u.onend = () => setSpeaking(false);
      u.onerror = () => setSpeaking(false);
      synth.speak(u);
    });
    setSpeaking(parts.length > 0);
  }
  return (
    <button type="button" onClick={toggle} aria-pressed={speaking} className={buttonClass("secondary", "sm")}>
      {speaking ? "Parar" : label}
    </button>
  );
}
