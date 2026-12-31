"use client";

import { useActionState } from "react";
import { Button, Field, Input } from "@/components/ui";
import { ActionForm, FormMessage, SubmitButton } from "@/components/form";
import { useRouter } from "next/navigation";
import { beginTwoFactorAction, confirmTwoFactorAction, manageTwoFactorAction } from "./actions";

const CODE_INPUT = { autoComplete: "one-time-code", spellCheck: false, maxLength: 20, required: true } as const;

/** Mostrados uma única vez: o banco só guarda o resumo deles. */
function RecoveryCodes({ codes }: { codes: string[] }) {
  const router = useRouter();
  return (
    <div className="grid gap-4">
      <div>
        <p className="font-medium text-fg">Guarde estes códigos de reserva</p>
        <p className="mt-0.5 text-base text-muted">
          Cada um entra uma vez, no lugar do celular. Eles não aparecem de novo.
        </p>
      </div>
      <ul className="grid max-w-md grid-cols-2 gap-x-6 gap-y-1 rounded-md border border-line p-4 font-mono text-base text-fg select-all">
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <div>
        <Button variant="secondary" onClick={() => router.refresh()}>
          Já guardei
        </Button>
      </div>
    </div>
  );
}

function Setup() {
  const [setup, begin] = useActionState(beginTwoFactorAction, { status: "idle" });
  const [done, confirm] = useActionState(confirmTwoFactorAction, { status: "idle" });
  if (done.status === "ok" && done.data)
    return (
      <div className="grid gap-4 p-5">
        <FormMessage state={done} />
        <RecoveryCodes codes={done.data} />
      </div>
    );
  if (setup.status !== "ok" || !setup.data)
    return (
      <ActionForm action={begin} state={setup} className="grid gap-4 p-5 md:max-w-md">
        <p className="text-base text-muted">
          Além da senha, o login pede um código do seu celular. Use o Google Authenticator, o Authy ou outro aplicativo
          autenticador.
        </p>
        <Field label="Sua senha" htmlFor="tf-password" hint="Para confirmar que é você.">
          <Input id="tf-password" name="password" type="password" autoComplete="current-password" required />
        </Field>
        <FormMessage state={setup} />
        <div>
          <SubmitButton variant="secondary">Ligar duas etapas</SubmitButton>
        </div>
      </ActionForm>
    );
  return (
    <div className="grid gap-6 p-5 md:grid-cols-[180px_minmax(0,1fr)]">
      {/* eslint-disable-next-line @next/next/no-img-element -- QR gerado agora, em data URI */}
      <img src={setup.data.qr} alt="QR code para o aplicativo autenticador" className="size-44 rounded-md bg-white" />
      <ActionForm action={confirm} state={done} className="grid content-start gap-4 md:max-w-md">
        <p className="text-base text-fg">
          Leia o QR code com o aplicativo. Se não der para ler, digite a chave:{" "}
          <code className="font-mono break-all select-all">{setup.data.secret.replace(/(.{4})/g, "$1 ").trim()}</code>
        </p>
        <Field label="Código do aplicativo" htmlFor="tf-code">
          <Input id="tf-code" name="code" inputMode="numeric" {...CODE_INPUT} />
        </Field>
        <FormMessage state={done} />
        <div>
          <SubmitButton>Confirmar e ligar</SubmitButton>
        </div>
      </ActionForm>
    </div>
  );
}

function Manage({ recoveryLeft }: { recoveryLeft: number }) {
  const [state, action] = useActionState(manageTwoFactorAction, { status: "idle" });
  if (state.status === "ok" && state.data)
    return (
      <div className="grid gap-4 p-5">
        <FormMessage state={state} />
        <RecoveryCodes codes={state.data} />
      </div>
    );
  return (
    <ActionForm action={action} state={state} resetOnSuccess className="grid gap-4 p-5 md:grid-cols-2">
      <p className={recoveryLeft < 3 ? "text-base text-warn md:col-span-2" : "text-base text-muted md:col-span-2"}>
        {recoveryLeft === 0
          ? "Os códigos de reserva acabaram. Gere outros."
          : `${recoveryLeft === 1 ? "Resta 1 código de reserva" : `Restam ${recoveryLeft} códigos de reserva`}.`}{" "}
        Para trocar os códigos ou desligar, confirme a senha e o código.
      </p>
      <Field label="Sua senha" htmlFor="tf-password">
        <Input id="tf-password" name="password" type="password" autoComplete="current-password" required />
      </Field>
      <Field label="Código do aplicativo ou de reserva" htmlFor="tf-code">
        <Input id="tf-code" name="code" {...CODE_INPUT} />
      </Field>
      <div className="md:col-span-2">
        <FormMessage state={state} />
      </div>
      <div className="flex flex-wrap gap-2 md:col-span-2">
        <SubmitButton variant="secondary" name="intent" value="renovar">
          Trocar códigos de reserva
        </SubmitButton>
        <SubmitButton variant="ghost" name="intent" value="desligar">
          Desligar duas etapas
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

export function TwoFactorForm({ enabled, recoveryLeft }: { enabled: boolean; recoveryLeft: number }) {
  return enabled ? <Manage recoveryLeft={recoveryLeft} /> : <Setup />;
}
