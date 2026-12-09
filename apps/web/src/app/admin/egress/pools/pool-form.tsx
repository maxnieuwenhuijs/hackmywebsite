import Link from "next/link";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { codeLabel } from "@/components/admin/i18n";
import { CARD, FIELD_LABEL, INPUT } from "@/components/admin/ui";
import { getT } from "@/i18n/server";

type PoolValues = {
  id?: string;
  cidr: string;
  region: string;
  provider: string;
  ptr: string | null;
  notes: string | null;
  status: string;
};

const HINT = "mt-1.5 block text-xs leading-5 text-slate-500";

/** The fields of an egress range. The CIDR is set once: a different range is a new entry. */
export async function PoolForm({
  action,
  pool,
  submitLabel,
}: {
  action: (formData: FormData) => Promise<void>;
  pool: PoolValues | null;
  submitLabel: string;
}) {
  const t = await getT("admin.pools");
  const tc = await getT("admin.common");
  const te = await getT("admin.enums");
  const states: Array<[string, string]> = [
    ["RESERVED", t("form.states.RESERVED")],
    ["ACTIVE", t("form.states.ACTIVE")],
    ["OFFLINE", t("form.states.OFFLINE")],
  ];
  const quarantined = pool?.status === "QUARANTINED";
  return (
    <form action={action} className={`mt-6 ${CARD} p-5 sm:p-6`}>
      {pool?.id ? <input type="hidden" name="id" value={pool.id} /> : null}
      <div className="grid gap-5 sm:grid-cols-2">
        <label className="block">
          <span className={FIELD_LABEL}>{t("form.cidr")}</span>
          {pool?.id ? (
            <input value={pool.cidr} readOnly disabled className={`${INPUT} mt-1.5 bg-slate-50 font-mono text-slate-500`} />
          ) : (
            <input name="cidr" required placeholder="203.0.113.0/28" className={`${INPUT} mt-1.5 font-mono`} />
          )}
          <span className={HINT}>{pool?.id ? t("form.cidrFixed") : t("form.cidrHint")}</span>
        </label>
        <label className="block">
          <span className={FIELD_LABEL}>{tc("state")}</span>
          {quarantined ? (
            <>
              <input value={codeLabel(te, "egressStatus", "QUARANTINED")} readOnly disabled className={`${INPUT} mt-1.5 bg-slate-50 text-slate-500`} />
              <span className={HINT}>{t("form.quarantinedHint")}</span>
            </>
          ) : (
            <>
              <select name="status" defaultValue={pool?.status || "RESERVED"} className={`${INPUT} mt-1.5`}>
                {states.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
              <span className={HINT}>{t("form.activeHint")}</span>
            </>
          )}
        </label>
        <label className="block">
          <span className={FIELD_LABEL}>{t("form.provider")}</span>
          <input name="provider" required maxLength={120} defaultValue={pool?.provider || ""} placeholder={t("form.providerPlaceholder")} className={`${INPUT} mt-1.5`} />
        </label>
        <label className="block">
          <span className={FIELD_LABEL}>{t("form.region")}</span>
          <input name="region" required maxLength={60} defaultValue={pool?.region || ""} placeholder={t("form.regionPlaceholder")} className={`${INPUT} mt-1.5`} />
        </label>
        <label className="block sm:col-span-2">
          <span className={FIELD_LABEL}>{t("form.ptr")}</span>
          <input name="ptr" maxLength={253} defaultValue={pool?.ptr || ""} placeholder="scan-01.hackmywebsite.ai" className={`${INPUT} mt-1.5 font-mono`} />
          <span className={HINT}>{t("form.ptrHint")}</span>
        </label>
        <label className="block sm:col-span-2">
          <span className={FIELD_LABEL}>{t("form.notes")}</span>
          <textarea
            name="notes"
            rows={3}
            maxLength={2000}
            defaultValue={pool?.notes || ""}
            placeholder={t("form.notesPlaceholder")}
            className={`${INPUT} mt-1.5`}
          />
        </label>
      </div>
      <div className="mt-6 flex flex-wrap gap-3">
        <button type="submit" className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`}>
          {submitLabel}
        </button>
        <Link href="/admin/egress" className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`}>
          {tc("cancel")}
        </Link>
      </div>
    </form>
  );
}
