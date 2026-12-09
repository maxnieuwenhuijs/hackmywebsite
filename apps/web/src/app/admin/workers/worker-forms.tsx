"use client";

import { useActionState } from "react";
import { Icon } from "@/components/icon";
import { useT } from "@/i18n/client";
import type { Translate } from "@/i18n/translator";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { registerWorkerAction, rotateWorkerTokenAction } from "./actions";
import type { WorkerActionState } from "./state";

const INPUT = "mt-1.5 w-full rounded-[2px] border border-slate-300 px-3 py-2 text-sm font-normal normal-case tracking-normal text-slate-900 outline-none focus:border-blue-700";
const LABEL = "block text-xs font-semibold uppercase tracking-[0.06em] text-slate-500";

/** The answer of a worker action in words. Every code has its own literal key, so the checker sees them all. */
function resultText(t: Translate, state: NonNullable<WorkerActionState>): string {
  const values = state.values;
  switch (state.code) {
    case "name-invalid":
      return t("result.name-invalid");
    case "egress-ip":
      return t("result.egress-ip");
    case "egress-range":
      return t("result.egress-range");
    case "egress-outside":
      return t("result.egress-outside");
    case "pepper-register":
      return t("result.pepper-register");
    case "name-taken":
      return t("result.name-taken");
    case "address-taken":
      return t("result.address-taken", values);
    case "registered":
      return t("result.registered", values);
    case "missing":
      return t("result.missing");
    case "pepper":
      return t("result.pepper");
    case "rotated":
      return t("result.rotated", values);
  }
}

/** The answer of a worker action. A new token is shown here once and is gone after a reload. */
function Result({ state }: { state: WorkerActionState }) {
  const t = useT("admin.workerForms");
  if (!state) return null;
  return (
    <div className="mt-3 rounded-[2px] border border-slate-200 bg-slate-50 p-3" role="status">
      <p className="flex items-start gap-2 text-sm leading-6 text-slate-700">
        <Icon name={state.ok ? "check_circle" : "error"} size={18} className={`mt-0.5 shrink-0 ${state.ok ? "text-emerald-600" : "text-red-600"}`} />
        <span>{resultText(t, state)}</span>
      </p>
      {state.token ? (
        <>
          <p className={`${LABEL} mt-3`}>{t("tokenFor", { worker: state.worker })}</p>
          <input
            readOnly
            value={state.token}
            aria-label={t("tokenFor", { worker: state.worker })}
            className={`${INPUT} bg-white font-mono text-xs`}
            onFocus={(event) => event.currentTarget.select()}
          />
          <p className="mt-2 flex items-start gap-1.5 text-xs leading-5 text-slate-500">
            <Icon name="content_copy" size={15} className="mt-0.5 shrink-0 text-slate-400" />
            <span>{t("copyNow")}</span>
          </p>
          <p className="mt-1 flex items-start gap-1.5 text-xs leading-5 text-slate-500">
            <Icon name="visibility_off" size={15} className="mt-0.5 shrink-0 text-slate-400" />
            <span>{t("shownOnce")}</span>
          </p>
        </>
      ) : null}
    </div>
  );
}

export function RegisterWorkerForm() {
  const t = useT("admin.workerForms");
  const [state, action, pending] = useActionState(registerWorkerAction, null);
  return (
    <form action={action} className="grid gap-3 sm:grid-cols-3">
      <label className={LABEL}>
        {t("name")}
        <input name="name" required maxLength={40} placeholder="worker-eu-1" className={INPUT} />
      </label>
      <label className={LABEL}>
        {t("sourceIp")}
        <input name="egressIp" maxLength={64} placeholder="203.0.113.10" className={`${INPUT} font-mono`} />
      </label>
      <label className={LABEL}>
        {t("range")}
        <input name="egressRange" maxLength={64} placeholder="203.0.113.0/28" className={`${INPUT} font-mono`} />
      </label>
      <div className="sm:col-span-3">
        <button className={`${BTN_PRIMARY} px-4 py-2 text-sm`} type="submit" disabled={pending}>
          {t("register")}
        </button>
        <Result state={state} />
      </div>
    </form>
  );
}

export function RotateTokenForm({ workerId, name }: { workerId: string; name: string }) {
  const t = useT("admin.workerForms");
  const [state, action, pending] = useActionState(rotateWorkerTokenAction, null);
  return (
    <form action={action}>
      <input type="hidden" name="workerId" value={workerId} />
      <button className={`${BTN_SECONDARY} px-3 py-2 text-xs`} type="submit" disabled={pending} aria-label={t("newTokenFor", { name })}>
        {t("newToken")}
      </button>
      <Result state={state} />
    </form>
  );
}
