import Link from "next/link";
import { requireAdmin } from "@/lib/authz";
import { ABUSE_CHANNELS, ABUSE_NATURES, normalizeIp, normalizeTarget } from "@/lib/abuse";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { Icon } from "@/components/icon";
import { getT } from "@/i18n/server";
import { codeLabel, codeMessages } from "@/components/admin/i18n";
import { CARD, FIELD_LABEL, FlashFromParams, INPUT, PageHeader, utcInputValue } from "@/components/admin/ui";
import { createTicketAction } from "../actions";

export const dynamic = "force-dynamic";

const ERROR_CODES = ["required", "received", "deadline", "occurred", "ip", "target"] as const;

const hint = "mt-1.5 block text-xs leading-5 text-slate-500";

export default async function NewAbuseTicketPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; ip?: string; target?: string }>;
}) {
  await requireAdmin();
  const t = await getT("admin.abuseNew");
  const tc = await getT("admin.common");
  const te = await getT("admin.enums");
  const params = await searchParams;
  const now = new Date();

  return (
    <div>
      <Link className="inline-flex items-center gap-2 text-xs text-slate-500 hover:text-slate-900" href="/admin/abuse">
        <Icon name="arrow_back" size={15} />
        {t("desk")}
      </Link>
      <div className="mt-3">
        <PageHeader eyebrow={t("desk")} title={t("title")} lead={t("lead")} />
      </div>

      <FlashFromParams params={params} ok={{}} error={codeMessages(t, "error", ERROR_CODES)} />

      <form action={createTicketAction} className={`mt-6 ${CARD} p-5 sm:p-6`}>
        <div className="grid gap-5 sm:grid-cols-2">
          <label className="block">
            <span className={FIELD_LABEL}>{t("sender")}</span>
            <input name="sender" required maxLength={320} placeholder="abusedesk@global.leaseweb.com" className={`${INPUT} mt-1.5`} />
            <span className={hint}>{t("senderHint")}</span>
          </label>
          <label className="block">
            <span className={FIELD_LABEL}>{t("noticeId")}</span>
            <input name="providerNoticeId" maxLength={190} placeholder="LSW-1234567" className={`${INPUT} mt-1.5`} />
          </label>
          <label className="block">
            <span className={FIELD_LABEL}>{t("channel")}</span>
            <select name="channel" defaultValue="email" className={`${INPUT} mt-1.5`}>
              {ABUSE_CHANNELS.map((channel) => (
                <option key={channel} value={channel}>
                  {codeLabel(te, "abuseChannel", channel)}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className={FIELD_LABEL}>{t("nature")}</span>
            <select name="nature" defaultValue="scan" className={`${INPUT} mt-1.5`}>
              {ABUSE_NATURES.map((nature) => (
                <option key={nature} value={nature}>
                  {codeLabel(te, "abuseNature", nature)}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className={FIELD_LABEL}>{t("receivedAt")}</span>
            <input name="receivedAt" type="datetime-local" defaultValue={utcInputValue(now)} className={`${INPUT} mt-1.5`} />
            <span className={hint}>{t("receivedAtHint")}</span>
          </label>
          <label className="block">
            <span className={FIELD_LABEL}>{t("deadlineAt")}</span>
            <input name="deadlineAt" type="datetime-local" className={`${INPUT} mt-1.5`} />
            <span className={hint}>{t("deadlineAtHint")}</span>
          </label>
          <label className="block">
            <span className={FIELD_LABEL}>{t("sourceIp")}</span>
            <input name="sourceIp" defaultValue={normalizeIp(params.ip) || ""} placeholder="203.0.113.10" className={`${INPUT} mt-1.5 font-mono`} />
            <span className={hint}>{t("sourceIpHint")}</span>
          </label>
          <label className="block">
            <span className={FIELD_LABEL}>{t("target")}</span>
            <input name="target" defaultValue={normalizeTarget(params.target) || ""} placeholder="shop.example.com" className={`${INPUT} mt-1.5`} />
            <span className={hint}>{t("targetHint")}</span>
          </label>
          <label className="block sm:col-span-2">
            <span className={FIELD_LABEL}>{t("occurredAt")}</span>
            <input name="occurredAt" type="datetime-local" className={`${INPUT} mt-1.5 sm:max-w-xs`} />
            <span className={hint}>{t("occurredAtHint")}</span>
          </label>
          <label className="block sm:col-span-2">
            <span className={FIELD_LABEL}>{t("rawMessage")}</span>
            <textarea name="rawMessage" rows={10} maxLength={200000} placeholder={t("rawMessagePlaceholder")} className={`${INPUT} mt-1.5 font-mono text-xs`} />
            <span className={hint}>{t("rawMessageHint")}</span>
          </label>
          <label className="block sm:col-span-2">
            <span className={FIELD_LABEL}>{t("notes")}</span>
            <textarea name="notes" rows={3} maxLength={10000} className={`${INPUT} mt-1.5`} />
          </label>
        </div>
        <div className="mt-6 flex flex-wrap gap-3">
          <button type="submit" className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`}>
            {t("submit")}
            <Icon name="arrow_forward" size={16} />
          </button>
          <Link href="/admin/abuse" className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`}>
            {tc("cancel")}
          </Link>
        </div>
      </form>
    </div>
  );
}
