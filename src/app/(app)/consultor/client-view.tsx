"use client";

import { useState } from "react";
import type { ConsultantView } from "@/server/services/consultant";
import { Conversation } from "@/components/consultant/conversation";
import { speech } from "@/components/consultant/drawer";
import { FindingList } from "@/components/consultant/findings";
import { Listen } from "@/components/consultant/listen";
import { SectionTitle } from "@/components/ui";

/** Um cliente em tela cheia: o que as regras viram à esquerda, a conversa à direita. */
export function ClientView({ initial }: { initial: ConsultantView }) {
  const [view, setView] = useState(initial);
  return (
    <>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-3xl text-md text-fg">{view.opening}</p>
        <Listen text={speech(view)} />
      </div>
      <div className="grid items-start gap-x-10 gap-y-8 xl:grid-cols-2">
        <div>
          <SectionTitle>O que os dados mostram</SectionTitle>
          <FindingList findings={view.findings} />
        </div>
        <div>
          <SectionTitle>Conversa</SectionTitle>
          <Conversation view={view} onView={setView} />
        </div>
      </div>
    </>
  );
}
