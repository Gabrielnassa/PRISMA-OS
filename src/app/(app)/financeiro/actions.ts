"use server";

import { refresh } from "next/cache";
import { requireAuth } from "@/server/auth/next";
import { formatBrl } from "@/lib/finance";
import { bool, runAction, str, type ActionState } from "@/server/actions";
import {
  addCharge,
  addExpense,
  changeCharge,
  removeExpense,
  saveContract,
  saveUsdRate,
  type ChargeOp,
} from "@/server/services/finance";

export async function saveContractAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    const { firstDue, fee } = await saveContract(auth, str(form, "clientId"), {
      monthlyFee: str(form, "monthlyFee"),
      dueDay: str(form, "dueDay"),
      startsOn: str(form, "startsOn"),
      endsOn: str(form, "endsOn"),
      notes: str(form, "notes"),
    });
    refresh();
    return {
      message: firstDue
        ? `Contrato salvo. A próxima cobrança é de ${formatBrl(fee)}, em ${firstDue.split("-").reverse().join("/")}.`
        : "Contrato salvo. Com essas datas, nenhuma cobrança será criada.",
    };
  });
}

export async function addChargeAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await addCharge(auth, {
      clientId: str(form, "clientId"),
      description: str(form, "description"),
      amount: str(form, "amount"),
      dueOn: str(form, "dueOn"),
    });
    refresh();
    return { message: "Cobrança registrada." };
  });
}

const DONE: Record<ChargeOp, string> = {
  pagar: "Marcada como paga.",
  cancelar: "Cobrança cancelada.",
  reabrir: "Cobrança reaberta.",
};

export async function chargeAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    const wanted = str(form, "op");
    const op: ChargeOp = wanted === "pagar" || wanted === "cancelar" ? wanted : "reabrir";
    await changeCharge(auth, str(form, "id"), op, { paidOn: str(form, "paidOn") });
    refresh();
    return { message: DONE[op] };
  });
}

export async function addExpenseAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await addExpense(auth, {
      clientId: str(form, "clientId"),
      description: str(form, "description"),
      amount: str(form, "amount"),
      month: str(form, "month"),
      monthly: bool(form, "monthly"),
    });
    refresh();
    return { message: "Despesa registrada." };
  });
}

export async function removeExpenseAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await removeExpense(auth, str(form, "id"), str(form, "month"));
    refresh();
    return { message: "Despesa removida." };
  });
}

export async function saveUsdRateAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const auth = await requireAuth();
  return runAction(async () => {
    await saveUsdRate(auth, str(form, "usdBrl"));
    refresh();
    return { message: "Cotação salva." };
  });
}
