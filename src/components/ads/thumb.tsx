"use client";

import { useState } from "react";

/** Miniatura do anúncio, servida pela plataforma; o endereço expira, então a falha vira um quadro neutro. */
export function Thumb({ src }: { src: string | null }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) return <span aria-hidden className="block size-7 shrink-0 rounded-sm bg-surface-2" />;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt=""
      width={28}
      height={28}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="size-7 shrink-0 rounded-sm bg-surface-2 object-cover"
    />
  );
}
