import Link from "next/link";
import { requireAdmin } from "@/lib/authz";
import { ABUSE_CHANNELS, ABUSE_NATURES, CHANNEL_LABELS, NATURE_LABELS, normalizeIp, normalizeTarget } from "@/lib/abuse";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { Icon } from "@/components/icon";
import { CARD, FIELD_LABEL, FlashFromParams, INPUT, PageHeader, utcInputValue } from "@/components/admin/ui";
import { createTicketAction } from "../actions";

export const dynamic = "force-dynamic";

const ERROR: Record<string, string> = {
  required: "Sender, channel and nature are required.",
  received: "The time of receipt is not a valid past time. Use UTC.",
  deadline: "The deadline is not a valid time. Use UTC, or leave it empty.",
  occurred: "The time of the traffic is not a valid time. Use UTC, or leave it empty.",
  ip: "The source IP is not a valid address.",
  target: "The target is not a valid host name.",
};

const hint = "mt-1.5 block text-xs leading-5 text-slate-500";

export default async function NewAbuseTicketPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; ip?: string; target?: string }>;
}) {
  await requireAdmin();
  const params = await searchParams;
  const now = new Date();

  return (
    <div>
      <Link className="inline-flex items-center gap-2 text-xs text-slate-500 hover:text-slate-900" href="/admin/abuse">
        <Icon name="arrow_back" size={15} />
        Abuse desk
      </Link>
      <div className="mt-3">
        <PageHeader
          eyebrow="Abuse desk"
          title="Log a notice."
          lead="Log it first, investigate after. Copy what the notice says, including the deadline. All times are UTC."
        />
      </div>

      <FlashFromParams params={params} ok={{}} error={ERROR} />

      <form action={createTicketAction} className={`mt-6 ${CARD} p-5 sm:p-6`}>
        <div className="grid gap-5 sm:grid-cols-2">
          <label className="block">
            <span className={FIELD_LABEL}>Sender</span>
            <input name="sender" required maxLength={320} placeholder="abusedesk@global.leaseweb.com" className={`${INPUT} mt-1.5`} />
            <span className={hint}>The address or name the notice came from.</span>
          </label>
          <label className="block">
            <span className={FIELD_LABEL}>Their notice id (optional)</span>
            <input name="providerNoticeId" maxLength={190} placeholder="LSW-1234567" className={`${INPUT} mt-1.5`} />
          </label>
          <label className="block">
            <span className={FIELD_LABEL}>Channel</span>
            <select name="channel" defaultValue="email" className={`${INPUT} mt-1.5`}>
              {ABUSE_CHANNELS.map((channel) => (
                <option key={channel} value={channel}>
                  {CHANNEL_LABELS[channel]}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className={FIELD_LABEL}>Nature</span>
            <select name="nature" defaultValue="scan" className={`${INPUT} mt-1.5`}>
              {ABUSE_NATURES.map((nature) => (
                <option key={nature} value={nature}>
                  {NATURE_LABELS[nature]}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className={FIELD_LABEL}>Received at (UTC)</span>
            <input name="receivedAt" type="datetime-local" defaultValue={utcInputValue(now)} className={`${INPUT} mt-1.5`} />
            <span className={hint}>When the notice reached us, not when you log it. The clock starts here.</span>
          </label>
          <label className="block">
            <span className={FIELD_LABEL}>Deadline in the notice (UTC)</span>
            <input name="deadlineAt" type="datetime-local" className={`${INPUT} mt-1.5`} />
            <span className={hint}>Leave empty when the notice names none. We then assume 24 hours from receipt and note that on the ticket.</span>
          </label>
          <label className="block">
            <span className={FIELD_LABEL}>Source IP (optional)</span>
            <input name="sourceIp" defaultValue={normalizeIp(params.ip) || ""} placeholder="203.0.113.10" className={`${INPUT} mt-1.5 font-mono`} />
            <span className={hint}>The address they say the traffic came from.</span>
          </label>
          <label className="block">
            <span className={FIELD_LABEL}>Target (optional)</span>
            <input name="target" defaultValue={normalizeTarget(params.target) || ""} placeholder="shop.example.com" className={`${INPUT} mt-1.5`} />
            <span className={hint}>The host that was hit. A full URL is fine, we keep the host.</span>
          </label>
          <label className="block sm:col-span-2">
            <span className={FIELD_LABEL}>Time of the traffic (UTC, optional)</span>
            <input name="occurredAt" type="datetime-local" className={`${INPUT} mt-1.5 sm:max-w-xs`} />
            <span className={hint}>The moment in their logs. With the source IP it leads to the run.</span>
          </label>
          <label className="block sm:col-span-2">
            <span className={FIELD_LABEL}>The notice, in full</span>
            <textarea name="rawMessage" rows={10} maxLength={200000} placeholder="Paste the whole message, headers included if you have them." className={`${INPUT} mt-1.5 font-mono text-xs`} />
            <span className={hint}>Stored with the ticket as plain text and handed over when the provider asks for the log.</span>
          </label>
          <label className="block sm:col-span-2">
            <span className={FIELD_LABEL}>Notes (optional)</span>
            <textarea name="notes" rows={3} maxLength={10000} className={`${INPUT} mt-1.5`} />
          </label>
        </div>
        <div className="mt-6 flex flex-wrap gap-3">
          <button type="submit" className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`}>
            Open the ticket
            <Icon name="arrow_forward" size={16} />
          </button>
          <Link href="/admin/abuse" className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`}>
            Cancel
          </Link>
        </div>
      </form>
    </div>
  );
}
