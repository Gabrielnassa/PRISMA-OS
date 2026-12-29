"use client";

import { CopyButton } from "@/components/copy-button";
import { Alert } from "@/components/ui";
import { formSnippet, jsonExample, visitSnippet } from "@/lib/leads/snippet";
import type { IntakeUrls } from "@/server/services/landing-pages";

function Code({ title, hint, text, copy }: { title: string; hint: string; text: string; copy: string }) {
  return (
    <section className="min-w-0">
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-base font-medium text-fg">{title}</h3>
          <p className="text-sm text-muted">{hint}</p>
        </div>
        <CopyButton text={text} label={copy} />
      </div>
      <pre
        tabIndex={0}
        aria-label={title}
        className="max-h-64 overflow-auto rounded-sm border border-line bg-surface p-3 font-mono text-sm [overflow-wrap:anywhere] whitespace-pre-wrap text-fg"
      >
        {text}
      </pre>
    </section>
  );
}

/** Como ligar a página ao sistema. O endereço é secreto e não volta a aparecer. */
export function Instructions({
  urls,
  ctaText,
  consentText,
}: {
  urls: IntakeUrls;
  ctaText: string;
  consentText: string;
}) {
  const input = { ...urls, ctaText, consentText };
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <Alert tone="warning" title="Copie agora">
        Este endereço não aparece de novo. Se perder, gere outro.
      </Alert>
      <Code
        title="Endereço para receber leads"
        hint="Cole no webhook da ferramenta de formulário. Aceita POST em JSON ou formulário."
        text={urls.leadUrl}
        copy="Copiar endereço"
      />
      <Code
        title="Formulário pronto"
        hint="Cole no HTML da página. Para voltar ao site depois do envio, inclua um campo escondido _redirect com um endereço do mesmo domínio."
        text={formSnippet(input)}
        copy="Copiar formulário"
      />
      <Code
        title="Contagem de visitas"
        hint="Cole depois do formulário. Conta uma visita por sessão e leva os UTMs do link para o lead. Não grava cookie nem identifica a pessoa."
        text={visitSnippet(input)}
        copy="Copiar script"
      />
      <Code
        title="Exemplo em JSON"
        hint="Para quem programa. O Idempotency-Key evita lead repetido quando o envio é refeito."
        text={jsonExample(input)}
        copy="Copiar exemplo"
      />
    </div>
  );
}
