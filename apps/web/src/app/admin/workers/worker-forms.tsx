"use client";

import { useActionState } from "react";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { registerWorkerAction, rotateWorkerTokenAction } from "./actions";
import type { WorkerActionState } from "./state";

const INPUT = "mt-1.5 w-full rounded-[2px] border border-slate-300 px-3 py-2 text-sm font-normal normal-case tracking-normal text-slate-900 outline-none focus:border-blue-700";
const LABEL = "block text-xs font-semibold uppercase tracking-[0.06em] text-slate-500";

/** The answer of a worker action. A new token is shown here once and is gone after a reload. */
function Result({ state }: { state: WorkerActionState }) {
  if (!state) return null;
  return (
    <div className="mt-3 rounded-[2px] border border-slate-200 bg-slate-50 p-3" role="status">
      <p className="flex items-start gap-2 text-sm leading-6 text-slate-700">
        <span className={`mt-2 h-1.5 w-1.5 shrink-0 rounded-full ${state.ok ? "bg-emerald-500" : "bg-red-500"}`} />
        {state.message}
      </p>
      {state.token ? (
        <>
          <p className={`${LABEL} mt-3`}>Token for {state.worker}</p>
          <input readOnly value={state.token} aria-label={`Token for ${state.worker}`} className={`${INPUT} bg-white font-mono text-xs`} onFocus={(event) => event.currentTarget.select()} />
          <p className="mt-2 text-xs leading-5 text-slate-500">
            Copy it now and set it as HMW_WORKER_TOKEN on the worker. It is shown once: only its hash is stored here.
          </p>
        </>
      ) : null}
    </div>
  );
}

export function RegisterWorkerForm() {
  const [state, action, pending] = useActionState(registerWorkerAction, null);
  return (
    <form action={action} className="grid gap-3 sm:grid-cols-3">
      <label className={LABEL}>
        Name
        <input name="name" required maxLength={40} placeholder="worker-eu-1" className={INPUT} />
      </label>
      <label className={LABEL}>
        Source IP
        <input name="egressIp" maxLength={64} placeholder="203.0.113.10" className={`${INPUT} font-mono`} />
      </label>
      <label className={LABEL}>
        Range
        <input name="egressRange" maxLength={64} placeholder="203.0.113.0/28" className={`${INPUT} font-mono`} />
      </label>
      <div className="sm:col-span-3">
        <button className={`${BTN_PRIMARY} px-4 py-2 text-sm`} type="submit" disabled={pending}>
          Register worker
        </button>
        <Result state={state} />
      </div>
    </form>
  );
}

export function RotateTokenForm({ workerId, name }: { workerId: string; name: string }) {
  const [state, action, pending] = useActionState(rotateWorkerTokenAction, null);
  return (
    <form action={action}>
      <input type="hidden" name="workerId" value={workerId} />
      <button className={`${BTN_SECONDARY} px-3 py-2 text-xs`} type="submit" disabled={pending} aria-label={`New token for ${name}`}>
        New token
      </button>
      <Result state={state} />
    </form>
  );
}
