import Link from "next/link";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { CARD, FIELD_LABEL, INPUT } from "@/components/admin/ui";

type PoolValues = {
  id?: string;
  cidr: string;
  region: string;
  provider: string;
  ptr: string | null;
  notes: string | null;
  status: string;
};

const STATES: Array<[string, string]> = [
  ["RESERVED", "Reserved: ours, not in service yet"],
  ["ACTIVE", "Active: in service"],
  ["OFFLINE", "Offline: out of service"],
];

/** The fields of an egress range. The CIDR is set once: a different range is a new entry. */
export function PoolForm({
  action,
  pool,
  submitLabel,
}: {
  action: (formData: FormData) => Promise<void>;
  pool: PoolValues | null;
  submitLabel: string;
}) {
  const quarantined = pool?.status === "QUARANTINED";
  return (
    <form action={action} className={`mt-6 ${CARD} p-5 sm:p-6`}>
      {pool?.id ? <input type="hidden" name="id" value={pool.id} /> : null}
      <div className="grid gap-5 sm:grid-cols-2">
        <label className="block">
          <span className={FIELD_LABEL}>Range (CIDR)</span>
          {pool?.id ? (
            <input value={pool.cidr} readOnly disabled className={`${INPUT} mt-1.5 bg-slate-50 font-mono text-slate-500`} />
          ) : (
            <input name="cidr" required placeholder="203.0.113.0/28" className={`${INPUT} mt-1.5 font-mono`} />
          )}
          <span className="mt-1.5 block text-xs leading-5 text-slate-500">
            {pool?.id ? "Fixed after creation. Add a new range instead of changing this one." : "IPv4, /24 or smaller, on its network address. It must not overlap a range that exists."}
          </span>
        </label>
        <label className="block">
          <span className={FIELD_LABEL}>State</span>
          {quarantined ? (
            <>
              <input value="Quarantined" readOnly disabled className={`${INPUT} mt-1.5 bg-slate-50 text-slate-500`} />
              <span className="mt-1.5 block text-xs leading-5 text-slate-500">Release the range on the egress page first. That takes a reason.</span>
            </>
          ) : (
            <>
              <select name="status" defaultValue={pool?.status || "RESERVED"} className={`${INPUT} mt-1.5`}>
                {STATES.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
              <span className="mt-1.5 block text-xs leading-5 text-slate-500">An active range is listed on the public abuse page.</span>
            </>
          )}
        </label>
        <label className="block">
          <span className={FIELD_LABEL}>Provider</span>
          <input name="provider" required maxLength={120} defaultValue={pool?.provider || ""} placeholder="LeaseWeb Netherlands" className={`${INPUT} mt-1.5`} />
        </label>
        <label className="block">
          <span className={FIELD_LABEL}>Region</span>
          <input name="region" required maxLength={60} defaultValue={pool?.region || ""} placeholder="EU, Amsterdam" className={`${INPUT} mt-1.5`} />
        </label>
        <label className="block sm:col-span-2">
          <span className={FIELD_LABEL}>Reverse DNS (optional)</span>
          <input name="ptr" maxLength={253} defaultValue={pool?.ptr || ""} placeholder="scan-01.hackmywebsite.ai" className={`${INPUT} mt-1.5 font-mono`} />
          <span className="mt-1.5 block text-xs leading-5 text-slate-500">The PTR name set at the provider. It is shown next to the range on the public abuse page.</span>
        </label>
        <label className="block sm:col-span-2">
          <span className={FIELD_LABEL}>Notes (optional)</span>
          <textarea name="notes" rows={3} maxLength={2000} defaultValue={pool?.notes || ""} placeholder="Contract reference, abuse contact at the provider, renewal date" className={`${INPUT} mt-1.5`} />
        </label>
      </div>
      <div className="mt-6 flex flex-wrap gap-3">
        <button type="submit" className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`}>
          {submitLabel}
        </button>
        <Link href="/admin/egress" className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`}>
          Cancel
        </Link>
      </div>
    </form>
  );
}
