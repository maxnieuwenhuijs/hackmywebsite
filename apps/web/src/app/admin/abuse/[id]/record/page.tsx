import Link from "next/link";
import { notFound } from "next/navigation";
import { getLocale, getT } from "@/i18n/server";
import { requireAdmin } from "@/lib/authz";
import { NATURE_LABELS, methodLabel, readSnapshot, type AbuseNature } from "@/lib/abuse";
import { abuseEmail } from "@/lib/abuse-contact";
import { audit } from "@/lib/audit";
import { statementInEnglish } from "@/lib/authorization";
import { prisma } from "@/lib/db";
import { formatEur } from "@/lib/pricing";
import { BTN_SECONDARY } from "@/lib/ui";
import { Icon } from "@/components/icon";
import { Logo } from "@/components/logo";
import { PrintButton } from "@/components/admin/page-tools";
import { HelpLine, LABEL, humanize, utc } from "@/components/admin/ui";

export const dynamic = "force-dynamic";

// The authorization record as one printable document: what staff attach to the reply
// to a provider. ?redact=1 leaves out the customer's address, IP and browser, for a
// reader who has no need for them. The record is an outward document and stays English;
// only the toolbar around it (left off on paper) follows the staff member's language.

const REDACTED = "[withheld]";

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1 border-b border-slate-100 py-2.5 sm:grid-cols-[220px_1fr]">
      <dt className={`${LABEL} text-slate-500`}>{label}</dt>
      <dd className="break-words text-sm text-slate-900">{children}</dd>
    </div>
  );
}

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-8 break-inside-avoid">
      <h2 className="border-b border-slate-300 pb-2 text-sm font-semibold text-slate-900">{title}</h2>
      <dl>{children}</dl>
    </section>
  );
}

const time = (value: string | null | undefined, fallback = "not recorded") => (value ? utc(new Date(value)) : fallback);

export default async function AbuseRecordPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ redact?: string }>;
}) {
  const admin = await requireAdmin();
  const t = await getT("admin.record");
  const locale = await getLocale();
  const { id } = await params;
  const redact = (await searchParams).redact === "1";
  const ticket = await prisma.abuseTicket.findUnique({ where: { id } });
  if (!ticket) notFound();
  const snapshot = readSnapshot(ticket.authorization);
  const statementEnglish = snapshot?.authorization ? statementInEnglish(snapshot.authorization) : null;
  const personal = (value: string | null | undefined, fallback = "not recorded") => (redact ? REDACTED : value || fallback);

  // Opening the record is opening personal data: it goes on the ticket's timeline.
  await audit({
    actor: admin.actor,
    action: "abuse.ticket.view_record",
    target: `abuse:${ticket.reference}`,
    meta: { redacted: redact, hasRecord: Boolean(snapshot) },
    userId: admin.userId,
  });

  return (
    <div className="mx-auto max-w-3xl bg-white p-6 sm:p-10 print:max-w-none print:p-0">
      {/* On paper this page is the record and nothing else: the site footer stays off it. */}
      <style>{"@media print { body > footer { display: none !important; } }"}</style>
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Link className="inline-flex items-center gap-2 text-xs text-slate-500 hover:text-slate-900" href={`/admin/abuse/${ticket.id}#record`}>
          <Icon name="arrow_back" size={15} />
          {t("back", { reference: ticket.reference })}
        </Link>
        <div className="flex flex-wrap gap-2">
          <Link href={`/admin/abuse/${ticket.id}/record${redact ? "" : "?redact=1"}`} className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`}>
            {redact ? t("showDetails") : t("hideDetails")}
          </Link>
          <PrintButton />
        </div>
      </div>
      {/* Staff who read the console in another language are told why the record below is English. */}
      {locale === "en" ? null : (
        <HelpLine icon="translate" className="mt-3 print:hidden">
          {t("english")}
        </HelpLine>
      )}

      <header className="mt-6 print:mt-0">
        <div className="flex">
          <Logo />
        </div>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight text-slate-900">Authorization record</h1>
        <p className="mt-2 text-sm leading-6 text-slate-600">
          Our ticket {ticket.reference}
          {ticket.providerNoticeId ? `, your notice ${ticket.providerNoticeId}` : ""}. Produced {utc(new Date())}. Contact: {abuseEmail()}.
        </p>
      </header>

      <Block title="The notice">
        <Row label="Received">{utc(ticket.receivedAt)}</Row>
        <Row label="Reported">{NATURE_LABELS[ticket.nature as AbuseNature] || humanize(ticket.nature)}</Row>
        <Row label="Source IP">{ticket.sourceIp || "not stated"}</Row>
        <Row label="Target">{ticket.target || "not stated"}</Row>
        <Row label="Time of the traffic">{utc(ticket.occurredAt, "not stated")}</Row>
      </Block>

      {!snapshot ? (
        <section className="mt-8" data-record="none">
          <h2 className="border-b border-slate-300 pb-2 text-sm font-semibold text-slate-900">No record</h2>
          <p className="mt-3 text-sm leading-6 text-slate-700">No assessment of ours is linked to this notice, so there is no authorization record to show.</p>
        </section>
      ) : (
        <div data-record={snapshot.complete ? "complete" : "gaps"}>
          {snapshot.gaps.length > 0 ? (
            <section className="mt-8">
              <h2 className="border-b border-slate-300 pb-2 text-sm font-semibold text-slate-900">Gaps in this record</h2>
              <ul className="mt-3 list-disc space-y-1 pl-5 text-sm leading-6 text-slate-700">
                {snapshot.gaps.map((gap) => (
                  <li key={gap}>{gap}</li>
                ))}
              </ul>
            </section>
          ) : null}

          <Block title="The assessment">
            <Row label="Run id">{snapshot.run.id}</Row>
            <Row label="Target">{snapshot.run.url}</Row>
            <Row label="Scope">
              {snapshot.run.host} only (plus www). {humanize(snapshot.run.tier)} tier, {snapshot.run.mode.toLowerCase()} mode, budget cap {formatEur(snapshot.run.customerBudgetCents)}.
            </Row>
            <Row label="Scan window">
              {time(snapshot.run.startedAt, "not started")} to {time(snapshot.run.finishedAt, "not finished")}
            </Row>
            <Row label="Source address">
              {snapshot.run.egressIp || "not recorded"}
              {snapshot.run.egressRange ? ` (range ${snapshot.run.egressRange})` : ""}
            </Row>
            {snapshot.run.scannerUserAgent ? (
              <Row label="User agent of the scanner">
                <span className="font-mono text-xs">{snapshot.run.scannerUserAgent}</span>
              </Row>
            ) : null}
            {/* The time the stop was ordered. A run that was being worked on ends within ten minutes of it. */}
            <Row label="Stop ordered">{snapshot.run.stopRequestedAt ? time(snapshot.run.stopRequestedAt) : ticket.runStoppedAt ? utc(ticket.runStoppedAt) : "no stop recorded"}</Row>
          </Block>

          <Block title="Proof of ownership">
            {snapshot.ownership ? (
              <>
                <Row label="Host">{snapshot.ownership.hostname}</Row>
                <Row label="Proven by">{methodLabel(snapshot.ownership.method)}</Row>
                <Row label="Recorded">{time(snapshot.ownership.verifiedAt)}</Row>
                <Row label="Valid until">
                  {time(snapshot.ownership.validUntil)}
                  {snapshot.ownership.revokedAt ? `, revoked ${time(snapshot.ownership.revokedAt)}` : ""}
                </Row>
                <Row label="Account">{personal(snapshot.ownership.accountEmail)}</Row>
                <Row label="Evidence">
                  <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-5">{redact ? REDACTED : JSON.stringify(snapshot.ownership.evidence ?? null, null, 2)}</pre>
                </Row>
                <Row label="Evidence hash (SHA-256)">
                  <span className="font-mono text-xs">{snapshot.ownership.evidenceHash}</span>
                </Row>
              </>
            ) : (
              <Row label="Proof">Nothing on file.</Row>
            )}
          </Block>

          <Block title="The customer's authorization for this assessment">
            {snapshot.authorization ? (
              <>
                <Row label="Given by">{personal(snapshot.authorization.accountEmail)}</Row>
                <Row label="Given at">{time(snapshot.authorization.acceptedAt)}</Row>
                <Row label="From">
                  {personal(snapshot.authorization.ip, "address not recorded")}
                  {redact ? "" : snapshot.authorization.userAgent ? `, ${snapshot.authorization.userAgent}` : ""}
                </Row>
                <Row label="For">
                  {snapshot.authorization.hostname}, {humanize(snapshot.authorization.tier)} tier, {snapshot.authorization.mode.toLowerCase()} mode
                </Row>
                <Row label="Tests that change data">{snapshot.authorization.aggressive ? "Explicitly allowed by the customer" : "Not allowed"}</Row>
                <Row label={`Statement (version ${snapshot.authorization.statementVersion})`}>
                  <span className="whitespace-pre-line">{snapshot.authorization.statement}</span>
                </Row>
                {statementEnglish ? (
                  <Row label="The same statement in English">
                    <span className="whitespace-pre-line" data-statement-english>
                      {statementEnglish}
                    </span>
                  </Row>
                ) : null}
                <Row label="Statement hash (SHA-256)">
                  <span className="font-mono text-xs">{snapshot.authorization.statementHash}</span>
                </Row>
                <Row label="Ownership checked again at start">{snapshot.authorization.recheckedAt ? time(snapshot.authorization.recheckedAt) : "not recorded"}</Row>
              </>
            ) : (
              <Row label="Authorization">Nothing on file.</Row>
            )}
          </Block>

          <p className="mt-8 text-xs leading-5 text-slate-500">
            This record was frozen on {time(snapshot.frozenAt)} and has not changed since. The assessment report itself is encrypted to the customer and is not part of this record.
          </p>
        </div>
      )}
    </div>
  );
}
