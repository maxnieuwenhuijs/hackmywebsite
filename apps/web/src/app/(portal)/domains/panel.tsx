import Link from "next/link";
import type { Domain, DomainVerification, OwnershipProof } from "@prisma/client";
import { Icon } from "@/components/icon";
import { prisma } from "@/lib/db";
import { BTN_SECONDARY, CHOICE, CHOICE_INPUT, STEP_INPUT } from "@/lib/ui";
import {
  MAX_DOMAINS_PER_ACCOUNT,
  METHOD_NAMES,
  domainState,
  formatClock,
  latestAttempts,
  mailboxState,
  openRunsOfDomain,
  parkedRuns,
  publishInfo,
} from "@/lib/verification";
import {
  CODE_MAX_ATTEMPTS,
  CODE_TTL_MINUTES,
  MAILBOX_PAUSE_MINUTES,
  MAILBOX_WRONG_TRIES_PER_DAY,
  PARKED_RUN_DAYS,
  ROLE_MAILBOXES,
  TXT_LABEL,
  checkFacts,
  isMailProviderDomain,
} from "@/lib/verification-core";
import { latestManualRequest, manualEvidence, manualState } from "@/lib/verification-manual";
import { removeDomainAction, sendEmailCodeAction, switchMailboxAction, verifyDomainAction } from "./actions";
import { errorMessage, noticeMessage } from "./messages";
import { Flash, StateChip, formatMoment as formatMomentEn } from "./ui";
import { getI18n } from "@/i18n/server";
import type { Translate } from "@/i18n/translator";
import { IconLines, MoreInfo } from "@/components/portal/more-info";
import { CopyValue, StepChoice, StepFlow, StepFooter, StepLink, StepScreen, StepSubmit, type FlowStep } from "@/components/portal/step-flow";

// The five methods with their icons, in the order they are offered.
const METHODS = [
  ["dns", "dns"],
  ["file", "description"],
  ["meta", "code"],
  ["email", "mail"],
  ["manual", "draw"],
] as const;

type Method = (typeof METHODS)[number][0];

function isMethod(value: string | undefined): value is Method {
  return METHODS.some(([id]) => id === value);
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function text(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

function fileSize(bytes: number) {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function runIds(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string" && /^[a-z0-9]+$/i.test(id)).slice(0, 20) : [];
}

/** Links to the assessments of this domain that a message is about. */
function RunLinks({ ids, t }: { ids: string[]; t: Translate }) {
  return ids.map((id, index) => (
    <Link key={id} className="text-blue-700 hover:underline" href={`/assessments/${id}`}>
      {ids.length === 1 ? t("openAssessment") : t("assessmentN", { n: index + 1 })}
    </Link>
  ));
}

/** One calm line about assessments of this domain, with a link to each of them. */
function RunsNote({ kind, ids, t, children }: { kind: "parked" | "resumed" | "cancelled" | "stopping"; ids: string[]; t: Translate; children: React.ReactNode }) {
  return (
    <div data-runs={kind} className="mt-6 rounded-[2px] border border-slate-200 bg-white p-4 text-sm leading-6 text-slate-600">
      <p>{children}</p>
      <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
        <RunLinks ids={ids} t={t} />
      </p>
    </div>
  );
}

/** The record of the signed authorization as a PDF: the statement that was signed and what we hold on the upload and the check. */
function RecordLink({ domainId, label }: { domainId: string; label: string }) {
  return (
    <p className="mt-2">
      <a data-record-download className="inline-flex items-center gap-1.5 text-blue-700 hover:underline" href={`/api/domains/${domainId}/authorization`}>
        <Icon name="download" size={16} />
        {label}
      </a>
    </p>
  );
}

/** One line that says what the proof on record is, in words. */
function evidenceLine(proof: OwnershipProof, t: Translate): string {
  const evidence = record(proof.evidence);
  if (proof.method === "dns") return t("evidence.dns", { name: text(evidence.recordName) ?? "" });
  if (proof.method === "file") return t("evidence.file", { url: text(evidence.finalUrl) ?? text(evidence.url) ?? t("evidence.yourSite") });
  if (proof.method === "meta") return t("evidence.meta", { url: text(evidence.finalUrl) ?? text(evidence.url) ?? t("evidence.yourSite") });
  if (proof.method === "email") return t("evidence.email", { mailbox: text(evidence.mailbox) ?? t("evidence.aRoleMailbox") });
  if (proof.method === "manual") {
    const signer = record(evidence.signer);
    return t("evidence.manual", { name: text(signer.name) ?? t("evidence.theSigner"), title: text(signer.title) ?? "", organisation: text(signer.organisation) ?? "" });
  }
  return t("evidence.dev");
}

/** The stored line of a check that did not succeed, "<key>: <detail>": what it means, and what we received. */
function lastResult(attempt: DomainVerification | undefined) {
  if (!attempt || attempt.usedAt || !attempt.lastError) return null;
  const split = attempt.lastError.indexOf(":");
  return {
    key: split > 0 ? attempt.lastError.slice(0, split) : attempt.lastError,
    detail: split > 0 ? checkFacts(attempt.lastError.slice(split + 1).trim()) : null,
    count: attempt.attempts,
  };
}

/** Something to copy, with the line that says where it goes. */
function CopyRow({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <div>
      <p className="mb-1.5 text-sm leading-6 text-slate-600">{label}</p>
      <CopyValue value={value} label={label} testId={testId} />
    </div>
  );
}

function Field({ id, label, ...input }: { id: string; label: string } & React.ComponentProps<"input">) {
  return (
    <div>
      <label htmlFor={id} className="text-sm text-slate-600">
        {label}
      </label>
      <input id={id} name={id} required {...input} className={`mt-1.5 ${STEP_INPUT}`} />
    </div>
  );
}

const SMALL_LINK = "inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900";

/** The screens of one domain. The address says which one (./page.tsx); without it, the domain itself does. */
export async function DomainScreens({
  domain,
  accountEmail,
  hasKey,
  method: askedMethod,
  step,
  confirmRemove = false,
  error,
  notice,
  devVerification,
}: {
  domain: Domain;
  accountEmail: string;
  /** Whether the customer can start a test now, or sets a report passphrase first. */
  hasKey: boolean;
  /** The method in the address, or "choose" for the choice itself. */
  method?: string;
  /** The step in the address, of a method that takes more than one. */
  step?: string;
  /** The question before a domain is removed (D18): ?remove=confirm. */
  confirmRemove?: boolean;
  /** The message keys in the address. */
  error?: string;
  notice?: string;
  devVerification: boolean;
}) {
  const now = new Date();
  const { t, f } = await getI18n("portal.domains");
  const tAll = (await getI18n()).t;
  const more = tAll("portal.explainer.more");
  const formatMoment = (date: Date) => formatMomentEn(date, f.intl);
  const formatDay = (date: Date) => date.toLocaleDateString(f.intl, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const methodName = (m: string | null | undefined) => (m && Object.hasOwn(METHOD_NAMES, m) ? t(`methods.${m}`) : m === "dev" ? t("methods.dev") : t("methods.unknown"));
  const method = isMethod(askedMethod) ? askedMethod : null;
  const host = domain.hostname;
  const state = domainState(domain, now);
  const stored = record(domain.evidence);
  // At a mail provider anybody can own admin@, so the role mailbox is not offered there (D23).
  const providerDomain = isMailProviderDomain(host);
  // The runs the last verification put back in the queue, or the last withdrawal ended.
  const noted = state === "verified" ? runIds(stored.resumedRuns) : state === "revoked" ? runIds(stored.cancelledRuns) : [];
  const [proof, attempts, manual, openCode, parked, notedRuns, openRuns, mailbox] = await Promise.all([
    prisma.ownershipProof.findFirst({ where: { domainId: domain.id }, orderBy: { verifiedAt: "desc" } }),
    latestAttempts(domain.id),
    latestManualRequest(domain.id),
    prisma.domainVerification.findFirst({
      where: { domainId: domain.id, method: "email", usedAt: null, expiresAt: { gt: now } },
      orderBy: { createdAt: "desc" },
    }),
    parkedRuns(domain.id),
    noted.length ? prisma.run.findMany({ where: { id: { in: noted }, domainId: domain.id }, select: { id: true, status: true, chargedCents: true } }) : [],
    // Assessments that keep the domain in the account: it cannot be removed while one is open.
    openRunsOfDomain(domain.id),
    // Paused after wrong codes, or switched off by an owner or by staff: for the host, in every account (S4).
    method === "email" && !providerDomain ? mailboxState(host, now) : null,
  ]);
  const manualOpen = manual && manualState(manual) === "open" ? manual : null;
  // The record download is of the newest request: under the proof it is offered only while that request is the approved one.
  const manualApproved = manual ? manualState(manual) === "approved" : false;
  // Only a document staff turned down. A request that closed when the domain was removed is no refusal.
  const manualRejected = manual && manualState(manual) === "rejected" && /^rejected:/.test(manual.lastError || "") ? manual : null;

  // -------------------------------------------------------- what the screens of the domain share

  const href = (query = "") => `/domains?domain=${domain.id}${query}`;
  const choose = href("&method=choose");
  const label = t("panel.label", { host });
  const shownState = state === "pending" && manualOpen ? "review" : state;
  const chip = <StateChip state={shownState} label={t(`state.${shownState}`)} />;
  const hostWithState = (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span className="break-all">{host}</span>
      {chip}
    </span>
  );
  const errorText = errorMessage(error, t);
  const noticeText = noticeMessage(notice, t);
  /** What the last action led to, with what we received when it was a check that failed. */
  const messageWith = (detail?: string | null) =>
    errorText ? (
      <Flash tone="error">
        {errorText}
        {detail ? <span className="mt-1 block text-xs leading-5 break-all text-slate-500">{t("received", { detail })}</span> : null}
      </Flash>
    ) : noticeText ? (
      <Flash tone={notice === "queued" ? "info" : "ok"}>{noticeText}</Flash>
    ) : null;
  const message = messageWith();

  const removeLink = (
    <Link className={SMALL_LINK} href={href("&remove=confirm")}>
      <Icon name="delete" size={18} />
      {t("remove.button")}
    </Link>
  );

  // Each note says what is true for a run now, not what was true when it was written:
  // a run that has started since is no longer "back in the queue".
  const runsNow = (keep: (run: (typeof notedRuns)[number]) => boolean) => noted.filter((id) => notedRuns.some((run) => run.id === id && keep(run)));
  const resumedRuns = state === "verified" ? runsNow((run) => run.status === "QUEUED") : [];
  const cancelledRuns = state === "revoked" ? runsNow((run) => run.status === "CANCELLED" && run.chargedCents === 0) : [];
  const stoppingRuns = state === "revoked" ? runsNow((run) => run.status === "RUNNING" || run.status === "REPORTING") : [];
  const runs = (
    <>
      {parked.length > 0 ? (
        <RunsNote kind="parked" t={t} ids={parked.map((run) => run.id)}>
          {t("runs.parked", { count: parked.length, days: PARKED_RUN_DAYS })}
        </RunsNote>
      ) : null}
      {resumedRuns.length > 0 ? (
        <RunsNote kind="resumed" t={t} ids={resumedRuns}>
          {t("runs.resumed", { count: resumedRuns.length })}
        </RunsNote>
      ) : null}
      {cancelledRuns.length > 0 ? (
        <RunsNote kind="cancelled" t={t} ids={cancelledRuns}>
          {t("runs.cancelled", { count: cancelledRuns.length })}
        </RunsNote>
      ) : null}
      {stoppingRuns.length > 0 ? (
        <RunsNote kind="stopping" t={t} ids={stoppingRuns}>
          {t("runs.stopping", { count: stoppingRuns.length })}
        </RunsNote>
      ) : null}
    </>
  );

  const proofOnRecord = proof ? (
    <MoreInfo label={t("proof.title")}>
      <p>{evidenceLine(proof, t)}</p>
      {proof.method === "manual" && manualApproved ? <RecordLink domainId={domain.id} label={t("manual.record")} /> : null}
      <dl className="mt-2 grid gap-1">
        {[
          [t("proof.method"), methodName(proof.method)],
          [t("proof.verified"), formatMoment(proof.verifiedAt)],
          [t("proof.validUntil"), formatDay(proof.validUntil)],
          [t("proof.account"), proof.accountEmail],
          [t("proof.covers"), t("proof.coversValue", { host })],
          [t("proof.reference"), proof.id],
        ].map(([term, value]) => (
          <div key={term} className="flex gap-3">
            <dt className="w-24 shrink-0 text-slate-500">{term}</dt>
            <dd className="min-w-0 break-all text-slate-800">{value}</dd>
          </div>
        ))}
      </dl>
      {proof.revokedAt ? (
        <p className="mt-2">
          {proof.revokedBy?.startsWith("customer:")
            ? t("proof.givenUp", { date: formatDay(proof.revokedAt) })
            : t("proof.withdrawn", { date: formatDay(proof.revokedAt) })}
        </p>
      ) : null}
    </MoreInfo>
  ) : null;

  // ------------------------------------------------------------------------------- which screen

  function screenToShow(): Method | "remove" | "choose" | "status" | "waiting" {
    if (confirmRemove) return "remove";
    if (method === "manual" && manualOpen) return "waiting";
    // A mail about a signed authorization leads to that method. Once it is approved there is nothing left to sign.
    if (method === "manual" && !step && state === "verified" && domain.verifiedMethod === "manual") return "status";
    if (method) return method;
    if (askedMethod === "choose") return "choose";
    if (state !== "pending") return "status";
    return manualOpen ? "waiting" : "choose";
  }
  const screen = screenToShow();

  // --------------------------------------------------------------- removing it, after a question

  if (screen === "remove") {
    return (
      <StepScreen flow="domain" id="remove" label={label} back={href()} title={t("remove.confirmTitle", { host })} notice={message}>
        {openRuns.length > 0 ? (
          <div data-remove="confirm" data-remove-blocked className="mt-4 text-sm leading-6 text-slate-600">
            <p>{t("remove.blocked", { host, count: openRuns.length })}</p>
            <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
              <RunLinks ids={openRuns.map((run) => run.id)} t={t} />
              <Link className="text-blue-700 hover:underline" href={href()}>
                {t("remove.keep")}
              </Link>
            </p>
          </div>
        ) : (
          <form action={removeDomainAction} aria-label={t("remove.confirmButton", { host })} data-remove="confirm">
            <input type="hidden" name="domainId" value={domain.id} />
            <input type="hidden" name="confirm" value="remove" />
            <p className="mt-4 text-sm leading-6 text-slate-600">{t("remove.confirmText", { max: MAX_DOMAINS_PER_ACCOUNT })}</p>
            <StepFooter>
              <div className="flex flex-col gap-3 sm:flex-row">
                <button className={`${BTN_SECONDARY} px-8 py-4 text-base font-medium break-all`} type="submit">
                  {t("remove.confirmButton", { host })}
                  <Icon name="delete" size={20} />
                </button>
                <Link className="inline-flex items-center justify-center px-4 py-2 text-base font-medium text-blue-700 hover:underline" href={href()}>
                  {t("remove.keep")}
                </Link>
              </div>
            </StepFooter>
          </form>
        )}
      </StepScreen>
    );
  }

  // ------------------------------------------------------------- step 2: how do you prove it

  if (screen === "choose") {
    return (
      <StepScreen
        flow="domain"
        id="choose"
        step={2}
        total={3}
        label={label}
        back={state === "pending" ? "/domains" : href()}
        title={t("ask.method")}
        lead={hostWithState}
        notice={message}
      >
        {runs}
        <nav aria-label={t("panel.methods")} className="mt-6 grid gap-3">
          {METHODS.map(([id, icon]) => (
            <StepChoice
              key={id}
              // The first step of the method: not the code screen of a code that was mailed before.
              href={href(`&method=${id}${id === "manual" ? "&step=1" : id === "email" && !openCode ? "&step=mailbox" : ""}`)}
              icon={icon}
              title={t(`methods.${id}`)}
              hint={t(`hints.${id}`)}
            />
          ))}
        </nav>
        {devVerification ? (
          <form action={verifyDomainAction} className="mt-3">
            <input type="hidden" name="domainId" value={domain.id} />
            <input type="hidden" name="method" value="dev" />
            <button className={`${BTN_SECONDARY} px-3 py-2 text-xs`} type="submit">
              {t("devVerify")}
            </button>
          </form>
        ) : null}
        <div className="mt-6 grid gap-4">
          <MoreInfo label={more}>
            <IconLines
              lines={[
                ["gpp_maybe", t("explainer.why")],
                ["looks_one", t("explainer.oneProof")],
                ["event", state === "verified" ? t("panel.fresh90") : t("explainer.valid")],
                ["push_pin", t("explainer.keep")],
              ]}
            />
          </MoreInfo>
          {state === "pending" ? (
            <>
              {proofOnRecord}
              <p>{removeLink}</p>
            </>
          ) : null}
        </div>
      </StepScreen>
    );
  }

  // ------------------------------------------------ step 3: a record, a file or a tag to publish

  if (screen === "dns" || screen === "file" || screen === "meta") {
    const info = publishInfo(domain);
    const result = lastResult(attempts[screen]);
    return (
      <StepScreen
        flow="domain"
        id={screen}
        step={3}
        total={3}
        label={label}
        back={choose}
        title={t(`methods.${screen}`)}
        lead={screen === "dns" ? t("dns.intro", { host }) : screen === "meta" ? t("meta.intro", { url: info.pageUrl }) : null}
        notice={messageWith(result && result.key === error ? result.detail : undefined)}
      >
        <form action={verifyDomainAction} data-method={screen}>
          <input type="hidden" name="domainId" value={domain.id} />
          <input type="hidden" name="method" value={screen} />
          <div className="mt-6 grid gap-4">
            {screen === "dns" ? (
              <>
                <p className="flex items-baseline gap-3 text-sm text-slate-600">
                  {t("dns.type")}
                  <span className="font-mono text-slate-900">TXT</span>
                </p>
                <CopyRow label={t("dns.name")} value={info.txtName} testId="txt-name" />
                <CopyRow label={t("dns.value")} value={info.value} testId="publish-value" />
              </>
            ) : screen === "file" ? (
              <>
                <CopyRow label={t("file.intro")} value={info.value} testId="publish-value" />
                <CopyRow label={t("file.serve")} value={info.fileUrl} testId="file-url" />
              </>
            ) : (
              <CopyValue label={t("methods.meta")} value={info.metaTag} testId="meta-tag" />
            )}
          </div>
          {result && !error ? (
            <div data-last-result={result.key} className="mt-4 text-xs leading-5 text-slate-500">
              <p>{t("lastCheck", { count: result.count, result: errorMessage(result.key, t) ?? "" })}</p>
              {result.detail ? <p className="mt-1 break-all">{t("received", { detail: result.detail })}</p> : null}
            </div>
          ) : null}
          <MoreInfo className="mt-4" label={more}>
            {screen === "dns" ? (
              <>
                {t("dns.noteBefore")} <span className="font-mono">{TXT_LABEL}</span> {t("dns.noteAfter")}
              </>
            ) : (
              t(`${screen}.note`, { host })
            )}
          </MoreInfo>
          <StepFooter>
            <StepSubmit icon="sync">{t("checkNow")}</StepSubmit>
          </StepFooter>
        </form>
      </StepScreen>
    );
  }

  // --------------------------------------------------- steps 3 and 4: a code to a role mailbox

  if (screen === "email") {
    // An owner holds a valid verification of the host. Only an owner (or staff) can switch mailbox codes off.
    const ownerSwitch =
      state === "verified" && !providerDomain ? (
        <MoreInfo className="mt-4" label={t("email.switchTitle")}>
          <div data-mailbox-switch={mailbox?.off ? `off-by-${mailbox.off.by}` : "on"}>
            <p>
              {!mailbox?.off
                ? t("email.switchOffText", { host })
                : mailbox.off.by === "owner"
                  ? t("email.switchedOffOwner", { date: formatMoment(mailbox.off.since), host })
                  : t("email.switchedOffStaff", { date: formatMoment(mailbox.off.since) })}
            </p>
            {mailbox?.off?.by === "staff" ? null : (
              <form action={switchMailboxAction} className="mt-2">
                <input type="hidden" name="domainId" value={domain.id} />
                <input type="hidden" name="switch" value={mailbox?.off ? "on" : "off"} />
                <button className={`${BTN_SECONDARY} px-4 py-2 text-sm`} type="submit">
                  {mailbox?.off ? t("email.switchOn") : t("email.switchOff")}
                  <Icon name={mailbox?.off ? "toggle_on" : "toggle_off"} size={16} />
                </button>
              </form>
            )}
          </div>
        </MoreInfo>
      ) : null;

    // The end of a pause as the page shows it, rounded up to the minute; a long pause ends on another day.
    const pauseEnd = mailbox?.paused ? new Date(Math.ceil(mailbox.paused.until.getTime() / 60_000) * 60_000) : null;
    const pauseEndsAnotherDay = pauseEnd ? pauseEnd.toISOString().slice(0, 10) !== now.toISOString().slice(0, 10) : false;
    const unavailable = providerDomain ? (
      <p data-mailbox-off="provider">{errorMessage("mailbox-provider", t)}</p>
    ) : mailbox?.off ? (
      <p data-mailbox-off="switched-off">{mailbox.off.by === "staff" ? t("email.offStaff", { host }) : t("email.offOwner", { host })}</p>
    ) : mailbox?.paused ? (
      <div data-mailbox-off="paused">
        <p>{t("email.paused", { time: formatClock(mailbox.paused.until) })}</p>
        {pauseEnd && pauseEndsAnotherDay ? <p className="mt-1 text-xs leading-5 text-slate-500">{t("email.pauseEnds", { date: formatDay(pauseEnd) })}</p> : null}
      </div>
    ) : null;

    if (unavailable) {
      return (
        <StepScreen flow="domain" id="mailbox" step={3} total={4} label={label} back={choose} title={t("methods.email")} notice={message}>
          <div className="mt-4 text-sm leading-6 text-slate-600">{unavailable}</div>
          <StepFooter>
            <StepLink href={choose}>{t("panel.chooseMethod")}</StepLink>
          </StepFooter>
          {ownerSwitch}
        </StepScreen>
      );
    }

    if (step === "code" || (step !== "mailbox" && openCode)) {
      return (
        <StepScreen
          flow="domain"
          id="code"
          step={4}
          total={4}
          label={label}
          back={href("&method=email&step=mailbox")}
          title={t("ask.code")}
          lead={
            openCode
              ? t("email.codeSent", {
                  mailbox: text(record(openCode.evidence).mailbox) ?? t("email.theMailbox"),
                  sent: formatMoment(openCode.createdAt),
                  expires: formatMoment(openCode.expiresAt),
                  used: openCode.attempts,
                  max: CODE_MAX_ATTEMPTS,
                })
              : null
          }
          notice={message}
        >
          <form action={verifyDomainAction} data-method="email">
            <input type="hidden" name="domainId" value={domain.id} />
            <input type="hidden" name="method" value="email" />
            <input
              name="code"
              required
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={9}
              placeholder="00000000"
              aria-label={t("email.codeLabel")}
              dir="ltr"
              className={`mt-6 font-mono tracking-[0.2em] ${STEP_INPUT}`}
            />
            <p className="mt-4">
              <Link className={SMALL_LINK} href={href("&method=email&step=mailbox")}>
                <Icon name="mail" size={18} />
                {t("ask.again")}
              </Link>
            </p>
            <StepFooter>
              <StepSubmit>{t("email.verify")}</StepSubmit>
            </StepFooter>
          </form>
          {ownerSwitch}
        </StepScreen>
      );
    }

    return (
      <StepScreen
        flow="domain"
        id="mailbox"
        step={3}
        total={4}
        label={label}
        back={choose}
        title={t("ask.mailbox")}
        lead={<span className="break-all">{host}</span>}
        notice={message}
      >
        <form action={sendEmailCodeAction} data-method="email">
          <input type="hidden" name="domainId" value={domain.id} />
          <fieldset className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3">
            <legend className="sr-only">{t("methods.email")}</legend>
            {ROLE_MAILBOXES.map((name) => (
              <label key={name} className={`flex cursor-pointer items-center gap-3 px-3 py-4 ${CHOICE}`}>
                <input type="radio" name="email" value={`${name}@${host}`} required defaultChecked={name === "security"} className={CHOICE_INPUT} />
                <span className="min-w-0 text-sm font-medium break-all text-slate-900" dir="ltr">
                  {name}@
                </span>
              </label>
            ))}
          </fieldset>
          <MoreInfo className="mt-4" label={more}>
            <p>{t("email.intro", { host, mailboxes: ROLE_MAILBOXES.map((name) => `${name}@`).join(", "), account: accountEmail })}</p>
            <p className="mt-2">{t("email.rules", { ttl: CODE_TTL_MINUTES, max: CODE_MAX_ATTEMPTS, wrong: MAILBOX_WRONG_TRIES_PER_DAY, pause: MAILBOX_PAUSE_MINUTES })}</p>
          </MoreInfo>
          <StepFooter>
            <StepSubmit icon="send">{t("email.send")}</StepSubmit>
          </StepFooter>
        </form>
        {ownerSwitch}
      </StepScreen>
    );
  }

  // ------------------------------------------------------- steps 3 to 5: a signed authorization

  if (screen === "manual") {
    const steps: FlowStep[] = [
      {
        id: "letter",
        title: t("ask.letter"),
        lead: t("manual.step2"),
        body: (
          <>
            {manualRejected ? (
              <div className="mt-6 rounded-[2px] border border-slate-200 bg-white p-4 text-sm leading-6 text-slate-600">
                <p className="font-medium text-slate-900">{t("manual.rejected")}</p>
                <p className="mt-1">{(manualRejected.lastError || "").replace(/^rejected:\s*/, "")}</p>
              </div>
            ) : null}
            <a className={`${BTN_SECONDARY} mt-6 px-5 py-3.5 text-base font-medium`} href={`/api/domains/${domain.id}/letter`}>
              <Icon name="download" size={20} />
              {t("manual.download")}
            </a>
            <MoreInfo className="mt-6" label={more}>
              <p>{t("manual.intro", { host })}</p>
              <p className="mt-2">
                {t("manual.download")} {t("manual.downloadAfter", { host })}
              </p>
            </MoreInfo>
          </>
        ),
      },
      {
        id: "signer",
        title: t("ask.signer"),
        body: (
          <div className="mt-6 grid gap-4 sm:grid-cols-2">
            <Field id="signerName" label={t("manual.signerName")} maxLength={120} autoComplete="off" />
            <Field id="signerTitle" label={t("manual.signerTitle")} maxLength={120} autoComplete="off" />
            <Field id="organisation" label={t("manual.organisation")} maxLength={160} autoComplete="off" />
            <Field id="signerEmail" label={t("manual.signerEmail")} type="email" maxLength={190} autoComplete="off" />
            <Field id="signerPhone" label={t("manual.signerPhone")} type="tel" maxLength={40} autoComplete="off" placeholder="+31 20 123 4567" />
          </div>
        ),
      },
      {
        id: "upload",
        title: t("ask.upload"),
        lead: t("manual.step3"),
        body: (
          <>
            <input
              aria-label={t("manual.document")}
              name="document"
              type="file"
              required
              accept="application/pdf,image/png,image/jpeg,.pdf,.png,.jpg,.jpeg"
              className={`mt-6 ${STEP_INPUT}`}
            />
            <label className="mt-4 flex cursor-pointer items-start gap-3 text-[13px] leading-6 text-slate-700">
              <input name="confirm" type="checkbox" required className="mt-0.5" />
              <span>{t("manual.confirm", { host })}</span>
            </label>
          </>
        ),
        end: <StepSubmit icon="upload">{t("manual.upload")}</StepSubmit>,
      },
    ];
    return (
      <div role="region" aria-label={label}>
        {/* After a refused upload the form is empty again: the details of the signer come first. */}
        <StepFlow
          flow="domain"
          data-method="manual"
          method="post"
          action={`/api/domains/${domain.id}/authorization`}
          encType="multipart/form-data"
          before={2}
          exit={choose}
          reach={error ? 2 : 1}
          start={error ? 2 : 1}
          notice={message}
          steps={steps}
        />
      </div>
    );
  }

  // ------------------------------------------------- a signed authorization that staff look at

  if (screen === "waiting") {
    return (
      <StepScreen flow="domain" id="waiting" label={label} back="/domains" title={t("manual.waiting")} lead={hostWithState} notice={message}>
        {manualOpen ? (
          <div className="mt-6 rounded-[2px] border border-slate-200 bg-white p-4 text-sm leading-6 break-words text-slate-600">
            <p>
              {t("manual.uploaded", {
                date: formatMoment(manualOpen.createdAt),
                file: manualEvidence(manualOpen)?.document.fileName ?? "",
                size: fileSize(manualEvidence(manualOpen)?.document.bytes ?? 0),
                signer: manualEvidence(manualOpen)?.signer.name ?? "",
              })}
            </p>
            <RecordLink domainId={domain.id} label={t("manual.record")} />
          </div>
        ) : null}
        {runs}
        <p className="mt-6 flex flex-wrap gap-x-6 gap-y-3">
          <Link className={SMALL_LINK} href={choose}>
            <Icon name="swap_horiz" size={18} />
            {t("panel.chooseMethod")}
          </Link>
          {removeLink}
        </p>
      </StepScreen>
    );
  }

  // --------------------------------------------------------------------- where the domain stands

  return (
    <StepScreen
      flow="domain"
      id="status"
      label={label}
      back="/domains"
      done={state === "verified"}
      title={host}
      lead={
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {chip}
          <span>
            {state === "verified" && domain.expiresAt
              ? t("validUntil", { method: methodName(domain.verifiedMethod), date: formatDay(domain.expiresAt) })
              : state === "expired"
                ? domain.expiresAt
                  ? t("panel.expiredOn", { date: formatDay(domain.expiresAt) })
                  : t("panel.expired")
                : text(stored.revokedReason)
                  ? t("panel.revokedReason", { reason: text(stored.revokedReason) ?? "" })
                  : t("panel.revoked")}
          </span>
        </span>
      }
      notice={message}
    >
      {state !== "verified" && manualOpen ? <Flash tone="info">{t("panel.manualOpen")}</Flash> : null}
      {runs}
      <StepFooter>
        {state !== "verified" ? (
          <StepLink href={choose}>{t("verifyAgain")}</StepLink>
        ) : hasKey ? (
          <StepLink href={`/assessments/new?domain=${domain.id}&step=2`}>{tAll("portal.dashboard.startAssessment")}</StepLink>
        ) : (
          <StepLink href="/report-key">{tAll("portal.newTest.reqKey.action")}</StepLink>
        )}
      </StepFooter>
      <div className="mt-8 grid gap-4">
        {proofOnRecord}
        <p className="flex flex-wrap gap-x-6 gap-y-3">
          {state === "verified" ? (
            <Link className={SMALL_LINK} href={choose}>
              <Icon name="sync" size={18} />
              {t("verifyAgain")}
            </Link>
          ) : null}
          {removeLink}
        </p>
      </div>
    </StepScreen>
  );
}
