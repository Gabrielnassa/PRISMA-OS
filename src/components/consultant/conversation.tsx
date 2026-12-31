"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useTransition } from "react";
import type { ConsultantMessage, ConsultantView } from "@/server/services/consultant";
import type { ActionState } from "@/server/actions";
import { SPECIALIST_NAMES, type TeamBody } from "@/lib/consultant/team";
import { askAction, closeAction, teamAction } from "@/app/(app)/consultor/actions";
import { Alert, Button, Textarea, cx, formatDateTime } from "../ui";
import { Listen } from "./listen";
import { PointList } from "./findings";

const STARTERS = ["O que está travando o resultado deste cliente?", "O que eu faço primeiro hoje?"];
const PIECE_STARTERS = ["Esta peça está boa? O que mudar?", "O gancho prende? Sugira outros."];

/** Conversa com o Consultor sobre um cliente, com a análise da equipe em segundo plano. */
export function Conversation({
  view,
  onView,
}: {
  view: ConsultantView;
  /** A ação devolve a conversa inteira atualizada. */
  onView: (v: ConsultantView) => void;
}) {
  const [question, setQuestion] = useState("");
  const [asking, setAsking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [useScreen, setUseScreen] = useState(true);
  const [pending, start] = useTransition();
  const end = useRef<HTMLDivElement>(null);
  const target = { clientId: view.clientId, contentId: useScreen ? (view.screen?.id ?? null) : null };
  const running = view.messages.some((m) => m.status === "running");
  const last = view.messages.at(-1);

  // Só mensagem nova leva a tela até o fim: ao abrir, as observações ficam à vista.
  const shown = `${last?.id}:${last?.status}:${asking}`;
  const first = useRef(shown);
  useEffect(() => {
    if (first.current === shown) return;
    first.current = "";
    end.current?.scrollIntoView({ block: "nearest" });
  }, [shown]);

  // Enquanto a equipe trabalha, a conversa se atualiza sozinha.
  useEffect(() => {
    if (!running) return;
    const path = view.screen ? `/conteudos/${view.screen.id}` : `/clientes/${view.clientId}`;
    const timer = setInterval(async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const res = await fetch(`/api/consultor?caminho=${encodeURIComponent(path)}`);
        const json = (await res.json()) as { view?: ConsultantView | null };
        if (json.view) onView(json.view);
      } catch {
        // sem conexão: tenta de novo na próxima volta
      }
    }, 4000);
    return () => clearInterval(timer);
  }, [running, view.clientId, view.screen, onView]);

  function run(fn: () => Promise<ActionState<ConsultantView>>, after?: () => void) {
    setError(null);
    start(async () => {
      const r = await fn().catch((): ActionState<ConsultantView> => ({
        status: "error",
        message: "Sem conexão. Tente de novo.",
      }));
      if (r.status === "ok" && r.data) {
        onView(r.data);
        after?.();
      } else if (r.status === "error") setError(r.message);
      setAsking(null);
    });
  }
  function ask(text: string) {
    const q = text.trim();
    if (!q || pending) return;
    setAsking(q);
    run(
      () => askAction({ ...target, id: view.nextId, question: q }),
      () => setQuestion(""),
    );
  }

  const followUps = last?.body?.followUps ?? [];
  const suggestions = view.messages.length ? followUps : [...(view.screen ? PIECE_STARTERS : []), ...STARTERS];
  return (
    <section aria-label="Conversa com o Consultor" className="flex flex-col gap-4">
      {view.messages.length ? (
        <ol className="flex flex-col gap-5">
          {view.messages.map((m) => (
            <li key={m.id}>
              <Message m={m} />
            </li>
          ))}
        </ol>
      ) : null}
      {asking ? (
        <div role="status">
          <Question text={asking} />
          <p className="mt-3 text-muted">Lendo os dados do cliente e pensando…</p>
        </div>
      ) : null}
      <div ref={end} />

      {!view.canAsk ? (
        <p className="text-muted">Seu acesso vê as observações. Perguntar é para quem cria conteúdo.</p>
      ) : !view.ai.ready ? (
        <Alert tone="warning" title="Nenhuma IA conectada">
          As observações por regra já funcionam. Para conversar,{" "}
          <Link href="/integracoes" className="text-accent hover:underline">
            conecte uma IA
          </Link>
          .
        </Alert>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            ask(question);
          }}
          className="flex flex-col gap-2"
        >
          {!asking && suggestions.length ? (
            <ul className="flex flex-col" aria-label="Sugestões de pergunta">
              {suggestions.map((s) => (
                <li key={s}>
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => ask(s)}
                    className="w-full py-1 text-left text-accent hover:underline disabled:text-faint max-md:min-h-11"
                  >
                    {s}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          <Textarea
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                ask(question);
              }
            }}
            rows={3}
            maxLength={4000}
            aria-label="Pergunta para o Consultor"
            placeholder={`Pergunte sobre ${view.clientName}`}
          />
          {view.screen ? (
            <label className="flex min-w-0 items-center gap-2 text-muted">
              <input type="checkbox" checked={useScreen} onChange={(e) => setUseScreen(e.target.checked)} />
              <span className="truncate">Considerar a peça “{view.screen.title}”</span>
            </label>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" disabled={pending || !question.trim()}>
              Perguntar
            </Button>
            <Button
              variant="secondary"
              disabled={pending || running}
              title="Especialistas de estratégia, criativo, tráfego e funil analisam em separado e o Consultor conclui. Usa até 5 chamadas de IA."
              onClick={() => run(() => teamAction(target))}
            >
              {running ? "Equipe analisando…" : "Pedir análise da equipe"}
            </Button>
            {view.messages.length ? (
              <Button variant="ghost" disabled={pending || running} onClick={() => run(() => closeAction(target))}>
                Nova conversa
              </Button>
            ) : null}
          </div>
          {view.ai.demo ? (
            <p className="text-sm text-muted">Modo de demonstração: as respostas repetem as regras, sem IA.</p>
          ) : null}
        </form>
      )}
      {error ? (
        <p role="alert" className="text-danger">
          {error}
        </p>
      ) : null}
    </section>
  );
}

function Question({ text, m }: { text: string; m?: ConsultantMessage }) {
  return (
    <div className="border-l border-control pl-3">
      <p className="text-sm text-muted">
        {m?.authorName ?? "Você"}
        {m ? ` · ${formatDateTime(m.createdAt)}` : ""}
        {m?.content ? ` · sobre “${m.content.title}”` : ""}
      </p>
      <p className="whitespace-pre-wrap text-fg">{text}</p>
    </div>
  );
}

const isTeam = (m: ConsultantMessage): m is ConsultantMessage & { body: TeamBody } =>
  m.kind === "team" && m.status === "done" && m.body !== null;

function spoken(m: ConsultantMessage): string {
  const points = (m.body?.points ?? []).map((p) => `${p.title}. ${p.reason} ${p.action}`);
  const plan = isTeam(m) ? ["Plano da semana.", ...m.body.plan.map((s) => s.step)] : [];
  return [m.text, ...points, ...plan].join("\n");
}

function Message({ m }: { m: ConsultantMessage }) {
  if (m.kind === "question") return <Question text={m.text} m={m} />;
  const who = m.kind === "team" ? "Análise da equipe" : "Consultor";
  if (m.status === "running")
    return (
      <p role="status" className="text-muted">
        A equipe está analisando. Leva alguns minutos; pode fechar e voltar depois.
      </p>
    );
  if (m.status === "failed")
    return (
      <Alert tone="danger" title={`${who} não respondeu`}>
        {m.error}
      </Alert>
    );
  return (
    <article aria-label={who} className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-muted">
          {who} · {formatDateTime(m.createdAt)}
          {m.body?.isDemo ? " · demonstração" : m.body?.model ? ` · ${m.body.model}` : ""}
        </p>
        <Listen text={spoken(m)} />
      </div>
      <p className="leading-relaxed whitespace-pre-wrap text-fg">{m.text}</p>
      <PointList points={m.body?.points ?? []} />
      {isTeam(m) ? <Team body={m.body} /> : null}
      {m.body?.unverified.length ? (
        <p className="text-sm text-warn">
          Confira antes de usar: {m.body.unverified.join(", ")}{" "}
          {m.body.unverified.length === 1 ? "não está" : "não estão"} nos dados do cliente.
        </p>
      ) : null}
    </article>
  );
}

function Team({ body }: { body: TeamBody }) {
  return (
    <>
      {body.plan.length ? (
        <div>
          <h4 className="mb-1 font-semibold text-fg">Plano para os próximos 7 dias</h4>
          <ol className="list-decimal space-y-1.5 pl-5">
            {body.plan.map((p, i) => (
              <li key={i}>
                <span className="text-fg">{p.step}</span>
                {p.why ? <span className="block text-muted">{p.why}</span> : null}
              </li>
            ))}
          </ol>
        </div>
      ) : null}
      <div className="border-t border-line">
        {body.specialists.map((s) => (
          <details key={s.id} className="border-b border-line py-2">
            <summary className="cursor-pointer font-medium text-fg">Parecer de {SPECIALIST_NAMES[s.id]}</summary>
            <p className="my-2 whitespace-pre-wrap text-muted">{s.summary}</p>
            <PointList points={s.points} />
          </details>
        ))}
        {body.skipped.map((s) => (
          <p key={s.id} className={cx("border-b border-line py-2 text-muted")}>
            {SPECIALIST_NAMES[s.id]} ficou de fora. {s.why}
          </p>
        ))}
      </div>
    </>
  );
}
