// The abuse desk's rules, as plain functions: ticket fields, deadlines, source-IP
// matching, the frozen authorization record, reply drafts and the provider export.
// See docs/ABUSE-RESPONSE.md. This module has no imports on purpose: unit tests load
// it without the app, and the database access lives in src/app/admin/abuse/data.ts.

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

export const ABUSE_CHANNELS = ["email", "provider-portal", "phone", "web-form", "other"] as const;
export const ABUSE_NATURES = ["scan", "exploit", "vuln-test", "copyright", "other"] as const;
export const ABUSE_RESOLUTIONS = ["authorized", "false-positive", "incident", "other"] as const;
export const TICKET_STATUSES = ["open", "acknowledged", "closed"] as const;

export type AbuseChannel = (typeof ABUSE_CHANNELS)[number];
export type AbuseNature = (typeof ABUSE_NATURES)[number];
export type AbuseResolution = (typeof ABUSE_RESOLUTIONS)[number];
export type TicketStatus = (typeof TICKET_STATUSES)[number];

export const CHANNEL_LABELS: Record<AbuseChannel, string> = {
  email: "Email",
  "provider-portal": "Provider portal",
  phone: "Phone",
  "web-form": "Web form",
  other: "Other",
};

export const NATURE_LABELS: Record<AbuseNature, string> = {
  scan: "Scan",
  exploit: "Exploit attempt",
  "vuln-test": "Vulnerability test",
  copyright: "Copyright",
  other: "Other",
};

export const RESOLUTION_LABELS: Record<AbuseResolution, string> = {
  authorized: "Authorized assessment",
  "false-positive": "False positive, not our traffic",
  incident: "Real incident",
  other: "Other",
};

/** Provider rule (LeaseWeb Policies C 12.3): keep the log two years after resolution. */
export const RETENTION_YEARS = 2;
/** Deadline assumed when the notice names none: the provider's usual Remedy Period. */
export const DEFAULT_DEADLINE_HOURS = 24;
/** The runbook asks for a substantive reply within four hours. */
export const URGENT_HOURS = 4;

// ---------------------------------------------------------------------------
// Addresses
// ---------------------------------------------------------------------------

export function parseIpv4(value: string): number | null {
  const match = value.trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!match) return null;
  const parts = match.slice(1).map(Number);
  if (parts.some((part) => part > 255)) return null;
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

function formatIpv4(value: number): string {
  return [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255].join(".");
}

/** A trimmed IPv4 or IPv6 address, or null. IPv6 is accepted for tickets, not for pools. */
export function normalizeIp(value: string | null | undefined): string | null {
  const text = (value || "").trim().toLowerCase();
  if (!text || text.length > 45) return null;
  if (parseIpv4(text) !== null) return formatIpv4(parseIpv4(text) as number);
  if (/^[0-9a-f:]+$/.test(text) && text.includes(":") && text.split(":").length <= 8 && !/:::/.test(text)) return text;
  return null;
}

export type Cidr = { base: number; prefix: number; size: number; text: string };

/** An IPv4 range in CIDR form with a correctly aligned network address, or null. */
export function parseCidr(value: string): Cidr | null {
  const match = value.trim().match(/^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/);
  if (!match) return null;
  const base = parseIpv4(match[1]);
  const prefix = Number(match[2]);
  if (base === null || prefix < 8 || prefix > 32) return null;
  const size = 2 ** (32 - prefix);
  if (base % size !== 0) return null;
  return { base, prefix, size, text: `${formatIpv4(base)}/${prefix}` };
}

export function ipInCidr(ip: string, cidr: string): boolean {
  const address = parseIpv4(ip);
  const range = parseCidr(cidr);
  if (address === null || !range) return false;
  return address >= range.base && address < range.base + range.size;
}

/** Every address of a range, up to `limit`. A /28 gives 16 addresses. */
export function cidrAddresses(cidr: string, limit = 256): string[] {
  const range = parseCidr(cidr);
  if (!range) return [];
  const count = Math.min(range.size, limit);
  return Array.from({ length: count }, (_, index) => formatIpv4(range.base + index));
}

/** Private, loopback, link-local and other ranges that can never be our public egress. */
export function isPublicIpv4(ip: string): boolean {
  const address = parseIpv4(ip);
  if (address === null) return false;
  const inRange = (cidr: string) => ipInCidr(ip, cidr);
  return !["0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.168.0.0/16", "224.0.0.0/8"].some(inRange) && address < 0xe0000000;
}

/** "soc@example.com" or "Name <soc@example.com>" gives "example.com". */
export function senderDomain(sender: string): string | null {
  const match = sender.trim().toLowerCase().match(/@([a-z0-9.-]+\.[a-z]{2,})>?\s*$/);
  return match ? match[1] : null;
}

/** A hostname from whatever the reporter pasted: URL, host with port, or bare host. */
export function normalizeTarget(value: string | null | undefined): string | null {
  let text = (value || "").trim().toLowerCase();
  if (!text) return null;
  text = text.replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/[/?#].*$/, "").replace(/:\d+$/, "");
  if (!text || text.length > 253 || !/^[a-z0-9.:-]+$/.test(text)) return null;
  return text;
}

// ---------------------------------------------------------------------------
// Time
// ---------------------------------------------------------------------------

/** Read "2026-12-02T14:05" (a datetime-local field) or any ISO string as UTC. */
export function parseUtcInput(value: string | null | undefined): Date | null {
  const text = (value || "").trim();
  if (!text) return null;
  const local = text.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/);
  const date = local
    ? new Date(Date.UTC(Number(local[1]), Number(local[2]) - 1, Number(local[3]), Number(local[4]), Number(local[5]), Number(local[6] || 0)))
    : new Date(text);
  if (Number.isNaN(date.getTime())) return null;
  // Date.UTC rolls "month 13" or "hour 99" over into a later date. Such input is a typo, not a time.
  if (local && date.toISOString().slice(0, 16) !== `${local[1]}-${local[2]}-${local[3]}T${local[4]}:${local[5]}`) return null;
  const year = date.getUTCFullYear();
  return year >= 2000 && year <= 2100 ? date : null;
}

/** Read "2026-12-02" as the start (or, with endOfDay, the end) of that UTC day. */
export function parseUtcDay(value: string | null | undefined, endOfDay = false): Date | null {
  const match = (value || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), endOfDay ? 23 : 0, endOfDay ? 59 : 0, endOfDay ? 59 : 0, endOfDay ? 999 : 0));
  if (Number.isNaN(date.getTime())) return null;
  // "2026-02-31" would roll over into March.
  return date.toISOString().slice(0, 10) === `${match[1]}-${match[2]}-${match[3]}` ? date : null;
}

export function defaultDeadline(receivedAt: Date): Date {
  return new Date(receivedAt.getTime() + DEFAULT_DEADLINE_HOURS * 60 * 60 * 1000);
}

export type DeadlineTone = "overdue" | "urgent" | "soon" | "ok" | "none" | "done";

/** Where a ticket stands against its deadline. Closed tickets are never overdue. */
export function deadlineState(
  deadlineAt: Date | null | undefined,
  now: Date,
  closed: boolean,
): { tone: DeadlineTone; msLeft: number | null } {
  if (closed) return { tone: "done", msLeft: null };
  if (!deadlineAt) return { tone: "none", msLeft: null };
  const msLeft = deadlineAt.getTime() - now.getTime();
  if (msLeft < 0) return { tone: "overdue", msLeft };
  if (msLeft <= URGENT_HOURS * 60 * 60 * 1000) return { tone: "urgent", msLeft };
  if (msLeft <= DEFAULT_DEADLINE_HOURS * 60 * 60 * 1000) return { tone: "soon", msLeft };
  return { tone: "ok", msLeft };
}

export function isOverdue(ticket: { deadlineAt: Date | null; status: string }, now: Date): boolean {
  return deadlineState(ticket.deadlineAt, now, ticket.status === "closed").tone === "overdue";
}

/** The day a closed ticket may be removed at the earliest. */
export function retainUntil(resolvedAt: Date | null | undefined): Date | null {
  if (!resolvedAt) return null;
  const date = new Date(resolvedAt.getTime());
  date.setUTCFullYear(date.getUTCFullYear() + RETENTION_YEARS);
  return date;
}

/**
 * Did something that lasted from `from` to `to` cover the moment `at`, give or take
 * the reporter's clock? An open end (`to` null) means "still going on".
 */
export function coversMoment(from: Date | null | undefined, to: Date | null | undefined, at: Date, toleranceMs: number): boolean {
  if (!from) return false;
  if (from.getTime() > at.getTime() + toleranceMs) return false;
  if (to && to.getTime() < at.getTime() - toleranceMs) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Stopping a run
// ---------------------------------------------------------------------------

/** A run in one of these states can still send traffic or start to. */
export const OPEN_RUN_STATUSES = ["QUEUED", "RUNNING", "REPORTING", "PENDING_VERIFICATION"] as const;
const WORKING_RUN_STATUSES = ["RUNNING", "REPORTING"];

export function isOpenRun(status: string): boolean {
  return (OPEN_RUN_STATUSES as readonly string[]).includes(status);
}

export function isWorkingRun(status: string): boolean {
  return WORKING_RUN_STATUSES.includes(status);
}

/** What a stop did to one run. */
export type StopResult = "cancelled" | "ended" | "stop-requested" | "already-requested" | "not-active" | "not-stopped" | "missing";

type RunMoment = { status: string; stopRequestedAt: Date | null } | null;

/**
 * Read the result of a stop from the run before and after it, and from whether the
 * kill switch reported the run as stopped. A waiting run ends at once. A run that is
 * being worked on gets an order and ten minutes. An order that was already there
 * stays as it was. A run the switch did not report was either over already, or, when
 * it is still open afterwards, the order did not take hold and staff must try again.
 */
export function stopResult(input: { before: RunMoment; after: RunMoment; reported: boolean }): StopResult {
  const { before, after } = input;
  if (!before) return "missing";
  if (!isOpenRun(before.status)) return "not-active";
  if (!after) return "missing";
  if (!input.reported) return isOpenRun(after.status) ? "not-stopped" : "not-active";
  if (!isWorkingRun(before.status)) return "cancelled";
  if (!isOpenRun(after.status)) return "ended";
  if (before.stopRequestedAt) return "already-requested";
  return "stop-requested";
}

export const STOP_RESULT_TEXT: Record<StopResult, string> = {
  cancelled: "The run was waiting and is cancelled.",
  ended: "The run was being worked on and has ended already.",
  "stop-requested": "The worker is told to stop. It has ten minutes, then the portal ends the run itself.",
  "already-requested": "A stop was already ordered for this run. The first order's ten minutes keep running.",
  "not-active": "The run was not active any more. There was nothing to stop.",
  "not-stopped": "The order did not take hold, because the run changed state at that moment. Look at the run and order the stop again.",
  missing: "The run no longer exists.",
};

export const CHARGE_CASES = ["none", "waived", "waived-earlier", "metered"] as const;
export type ChargeCase = (typeof CHARGE_CASES)[number];

/**
 * What the customer pays after a stop (contract D9). A run that had not started costs
 * nothing. A run that was working is charged for the work done, unless no valid
 * authorization is on file: then the stop costs the customer nothing.
 *
 * `waived` is what our order asked for. `orderWaived` is what the stop order on the run
 * says after the call, when it can be read: an earlier order that already waived the
 * charge stays in force, and then that is what is true.
 */
export function chargeCase(result: StopResult, waived: boolean, orderWaived: boolean | null = null): ChargeCase | null {
  if (result === "cancelled") return "none";
  if (result === "already-requested" && orderWaived === null) return null;
  if (result !== "stop-requested" && result !== "ended" && result !== "already-requested") return null;
  if (!(orderWaived ?? waived)) return "metered";
  return waived ? "waived" : "waived-earlier";
}

export const CHARGE_TEXT: Record<ChargeCase, string> = {
  none: "It had not started, so it costs the customer nothing.",
  waived: "No valid authorization is on file for it, so the customer is not charged.",
  "waived-earlier": "An earlier stop order already waived the charge, so the customer is not charged.",
  metered: "Its authorization is on file, so the work done until the stop is charged and the rest of the hold is released.",
};

/** One line for the ticket's "action taken", as it goes into the provider log. */
export function stopLine(input: { when: Date; runId: string; host: string | null; result: StopResult; charge: ChargeCase | null }): string {
  const time = `${input.when.toISOString().slice(0, 16).replace("T", " ")} UTC`;
  const run = input.host ? `run ${input.runId} (${input.host})` : `run ${input.runId}`;
  return `${time}: stop for ${run}. ${STOP_RESULT_TEXT[input.result]}${input.charge ? ` ${CHARGE_TEXT[input.charge]}` : ""}`;
}

// ---------------------------------------------------------------------------
// Ticket reference
// ---------------------------------------------------------------------------

const REFERENCE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

/** "AB-20261202-7K3Q": the day the notice was logged plus four characters nobody can misread. */
export function ticketReference(now: Date, randomBytes: Uint8Array): string {
  const day = now.toISOString().slice(0, 10).replaceAll("-", "");
  let suffix = "";
  for (let index = 0; index < 4; index++) suffix += REFERENCE_ALPHABET[(randomBytes[index] ?? 0) % REFERENCE_ALPHABET.length];
  return `AB-${day}-${suffix}`;
}

// ---------------------------------------------------------------------------
// The authorization record
// ---------------------------------------------------------------------------

type Json = unknown;

export type SnapshotRun = {
  id: string;
  url: string;
  host: string;
  tier: string;
  mode: string;
  status: string;
  customerBudgetCents: number;
  queuedAt: Date | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  egressIp: string | null;
  egressRange: string | null;
  stopRequestedAt?: Date | null;
  stopReason?: string | null;
  /** The User-Agent header the scanner sent, when the worker reported it. */
  scannerUserAgent?: string | null;
};

/**
 * A user agent as it may be shown and pasted into a reply: one line, no control
 * characters, at most 300 characters. Anything that is not a non-empty string is null.
 */
export function cleanUserAgent(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
  return text || null;
}

export type SnapshotAuthorization = {
  id: string;
  accountEmail: string;
  hostname: string;
  url: string;
  tier: string;
  mode: string;
  aggressive: boolean;
  statementVersion: string;
  statementHash: string;
  statement: string;
  ownershipProofId: string | null;
  ownership: Json;
  ip: string | null;
  userAgent: string | null;
  acceptedAt: Date;
  recheckedAt: Date | null;
  recheck: Json;
};

export type SnapshotProof = {
  id: string;
  accountEmail: string;
  hostname: string;
  method: string;
  evidence: Json;
  evidenceHash: string;
  scope: Json;
  ip: string | null;
  userAgent: string | null;
  verifiedAt: Date;
  validUntil: Date;
  revokedAt: Date | null;
  revokedBy: string | null;
  revokedReason: string | null;
};

export type SnapshotDomain = {
  id: string;
  hostname: string;
  status: string;
  method: string | null;
  verifiedAt: Date | null;
  expiresAt: Date | null;
};

export type AuthorizationSnapshot = {
  version: 1;
  frozenAt: string;
  /** True when the customer's authorization for this run AND the ownership proof behind it are on file. */
  complete: boolean;
  /** Plain-language gaps, shown to staff before they answer the provider. */
  gaps: string[];
  account: { userId: string | null; email: string | null };
  run: {
    id: string;
    url: string;
    host: string;
    tier: string;
    mode: string;
    status: string;
    customerBudgetCents: number;
    queuedAt: string | null;
    startedAt: string | null;
    finishedAt: string | null;
    egressIp: string | null;
    egressRange: string | null;
    stopRequestedAt: string | null;
    stopReason: string | null;
    /** Absent in records that were frozen before the scanner reported its user agent. */
    scannerUserAgent?: string | null;
  };
  authorization: null | {
    id: string;
    accountEmail: string;
    hostname: string;
    url: string;
    tier: string;
    mode: string;
    aggressive: boolean;
    statementVersion: string;
    statementHash: string;
    statement: string;
    ip: string | null;
    userAgent: string | null;
    acceptedAt: string;
    recheckedAt: string | null;
    recheck: Json;
    ownershipAtQueueTime: Json;
  };
  ownership: null | {
    id: string;
    accountEmail: string;
    hostname: string;
    method: string;
    evidence: Json;
    evidenceHash: string;
    scope: Json;
    ip: string | null;
    userAgent: string | null;
    verifiedAt: string;
    validUntil: string;
    revokedAt: string | null;
    revokedBy: string | null;
    revokedReason: string | null;
  };
  /** The domain row as it is now. Only a pointer: it can change, the proof above cannot. */
  domain: null | { id: string; hostname: string; status: string; method: string | null; verifiedAt: string | null; expiresAt: string | null };
};

const iso = (date: Date | null | undefined) => (date ? date.toISOString() : null);

/**
 * Freeze everything that proves a run was authorized into one JSON document. It is
 * stored on the ticket, so the record stays the same when the domain is verified
 * again later, or when the run or the account is removed.
 */
export function buildAuthorizationSnapshot(input: {
  now: Date;
  run: SnapshotRun;
  account: { userId: string | null; email: string | null };
  authorization: SnapshotAuthorization | null;
  proof: SnapshotProof | null;
  domain: SnapshotDomain | null;
}): AuthorizationSnapshot {
  const { run, authorization, proof, domain } = input;
  const gaps: string[] = [];
  if (!authorization) gaps.push("No authorization by the customer is on file for this run.");
  if (!proof) gaps.push("No ownership proof is on file for this run.");
  if (proof?.revokedAt) gaps.push(`The ownership proof was revoked on ${proof.revokedAt.toISOString()}.`);
  if (proof && run.startedAt && proof.validUntil.getTime() < run.startedAt.getTime()) {
    gaps.push("The ownership proof had expired when the run started.");
  }
  if (authorization && authorization.hostname.toLowerCase() !== run.host.toLowerCase()) {
    gaps.push(`The authorization names ${authorization.hostname}, the run targeted ${run.host}.`);
  }
  if (proof && proof.hostname.toLowerCase() !== run.host.toLowerCase() && `www.${proof.hostname}`.toLowerCase() !== run.host.toLowerCase() && proof.hostname.toLowerCase() !== `www.${run.host}`.toLowerCase()) {
    gaps.push(`The ownership proof is for ${proof.hostname}, the run targeted ${run.host}.`);
  }
  return {
    version: 1,
    frozenAt: input.now.toISOString(),
    complete: Boolean(authorization && proof) && gaps.length === 0,
    gaps,
    account: input.account,
    run: {
      id: run.id,
      url: run.url,
      host: run.host,
      tier: run.tier,
      mode: run.mode,
      status: run.status,
      customerBudgetCents: run.customerBudgetCents,
      queuedAt: iso(run.queuedAt),
      startedAt: iso(run.startedAt),
      finishedAt: iso(run.finishedAt),
      egressIp: run.egressIp,
      egressRange: run.egressRange,
      stopRequestedAt: iso(run.stopRequestedAt),
      stopReason: run.stopReason ?? null,
      scannerUserAgent: cleanUserAgent(run.scannerUserAgent),
    },
    authorization: authorization
      ? {
          id: authorization.id,
          accountEmail: authorization.accountEmail,
          hostname: authorization.hostname,
          url: authorization.url,
          tier: authorization.tier,
          mode: authorization.mode,
          aggressive: authorization.aggressive,
          statementVersion: authorization.statementVersion,
          statementHash: authorization.statementHash,
          statement: authorization.statement,
          ip: authorization.ip,
          userAgent: authorization.userAgent,
          acceptedAt: authorization.acceptedAt.toISOString(),
          recheckedAt: iso(authorization.recheckedAt),
          recheck: authorization.recheck ?? null,
          ownershipAtQueueTime: authorization.ownership ?? null,
        }
      : null,
    ownership: proof
      ? {
          id: proof.id,
          accountEmail: proof.accountEmail,
          hostname: proof.hostname,
          method: proof.method,
          evidence: proof.evidence ?? null,
          evidenceHash: proof.evidenceHash,
          scope: proof.scope ?? null,
          ip: proof.ip,
          userAgent: proof.userAgent,
          verifiedAt: proof.verifiedAt.toISOString(),
          validUntil: proof.validUntil.toISOString(),
          revokedAt: iso(proof.revokedAt),
          revokedBy: proof.revokedBy,
          revokedReason: proof.revokedReason,
        }
      : null,
    domain: domain
      ? { id: domain.id, hostname: domain.hostname, status: domain.status, method: domain.method, verifiedAt: iso(domain.verifiedAt), expiresAt: iso(domain.expiresAt) }
      : null,
  };
}

/** A snapshot read back from the database, or null when the JSON is not one. */
export function readSnapshot(value: unknown): AuthorizationSnapshot | null {
  if (!value || typeof value !== "object") return null;
  const snapshot = value as Partial<AuthorizationSnapshot>;
  if (snapshot.version !== 1 || !snapshot.run || typeof snapshot.run !== "object") return null;
  return snapshot as AuthorizationSnapshot;
}

export const METHOD_LABELS: Record<string, string> = {
  dns: "DNS TXT record",
  http: "File on the site",
  file: "File on the site",
  meta: "Meta tag on the site",
  email: "Code sent to a mailbox at the domain",
  signed: "Signed authorization",
  authorization: "Signed authorization",
  // The method the verification area calls "manual": a signed document that staff confirmed with the signer.
  manual: "Signed authorization",
  dev: "Local development shortcut",
};

export function methodLabel(method: string | null | undefined): string {
  if (!method) return "not recorded";
  return METHOD_LABELS[method.toLowerCase()] || method;
}

/** The two ticket columns that summarise the record: how ownership was proven, and when. */
export function authorizationSummary(snapshot: AuthorizationSnapshot): { type: string | null; at: Date | null } {
  if (snapshot.ownership) return { type: snapshot.ownership.method, at: new Date(snapshot.ownership.verifiedAt) };
  if (snapshot.authorization) return { type: "run-authorization-only", at: new Date(snapshot.authorization.acceptedAt) };
  return { type: null, at: null };
}

// ---------------------------------------------------------------------------
// Reply drafts (templates from docs/ABUSE-RESPONSE.md)
// ---------------------------------------------------------------------------

export type DraftTicket = {
  reference: string;
  receivedAt: Date;
  providerNoticeId: string | null;
  deadlineAt: Date | null;
  sourceIp: string | null;
  target: string | null;
  runStoppedAt: Date | null;
  actionTaken: string | null;
};

export type DraftFacts = {
  abuseEmail: string;
  abusePhone: string | null;
  officerName: string | null;
  /** The address staff sign with, when it differs from the abuse mailbox. */
  securityEmail?: string | null;
};

export type Draft = { subject: string; body: string };

const DRAFT_DATE = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function draftTime(date: Date | string | null | undefined, missing: string): string {
  if (!date) return missing;
  const value = typeof date === "string" ? new Date(date) : date;
  return Number.isNaN(value.getTime()) ? missing : `${DRAFT_DATE.format(value)} UTC`;
}

/**
 * The three replies from the runbook, filled with what the ticket knows. Whatever is
 * unknown stays in [square brackets], so nothing is claimed that is not on file.
 * The "authorized" reply and the counter-notice exist only with a complete record.
 */
export function replyDrafts(input: {
  ticket: DraftTicket;
  facts: DraftFacts;
  snapshot: AuthorizationSnapshot | null;
  /**
   * The run as it is now. The frozen record only knows the run as it was when it was linked.
   * `held`: an open hold covers the run, so it is paused.
   */
  run?: { status: string; finishedAt: Date | null; scannerUserAgent?: string | null; held?: boolean } | null;
}): { acknowledgement: Draft; authorized: Draft | null; counterNotice: Draft | null } {
  const { ticket, facts, snapshot } = input;
  const noticeId = ticket.providerNoticeId || ticket.reference;
  const name = facts.officerName || "[your name]";
  const phone = facts.abusePhone || "[phone]";
  const ip = ticket.sourceIp || "[source IP]";
  const target = ticket.target || snapshot?.run.host || "[target]";
  const answerBy = ticket.deadlineAt ? draftTime(ticket.deadlineAt, "[time]") : "[time, ask the sender for the deadline]";

  const acknowledgement: Draft = {
    subject: `Re: abuse notice ${noticeId} - acknowledgement`,
    body: [
      `Thank you for your message of ${draftTime(ticket.receivedAt, "[date]")}. We have opened ticket ${ticket.reference} and are investigating the traffic from ${ip} to ${target}.`,
      `Our abuse officer is ${name}, reachable at ${facts.abuseEmail} / ${phone}.`,
      `We will provide a substantive response with the evidence and any action taken by ${answerBy}, within the deadline you set. If we have the wrong contact or the deadline differs, please tell us immediately.`,
      "",
      `${name}, ${facts.securityEmail || facts.abuseEmail}`,
    ].join("\n"),
  };

  if (!snapshot || !snapshot.complete || !snapshot.ownership || !snapshot.authorization) {
    return { acknowledgement, authorized: null, counterNotice: null };
  }

  const finishedAt = input.run ? input.run.finishedAt : snapshot.run.finishedAt;
  // A stop order is not yet a stopped run: the worker gets ten minutes to obey.
  const stillStopping = Boolean(input.run && isOpenRun(input.run.status));
  const window = `${draftTime(snapshot.run.startedAt, "[start]")} to ${finishedAt ? draftTime(finishedAt, "[end]") : "still running"}`;
  // What the scanner called itself, so the provider can find it in their own logs. Unknown for older runs.
  const userAgent = cleanUserAgent(input.run?.scannerUserAgent) ?? cleanUserAgent(snapshot.run.scannerUserAgent) ?? "[user agent]";
  const action = ticket.runStoppedAt
    ? stillStopping
      ? `a stop was ordered at ${draftTime(ticket.runStoppedAt, "[time]")} and the run ends within ten minutes of that order`
      : `the run was stopped at ${draftTime(ticket.runStoppedAt, "[time]")}`
    : finishedAt
      ? `the run ended at ${draftTime(finishedAt, "[time]")} and no further traffic will be sent to this host from it`
      : "[say what was stopped or changed, and when]";
  const scope = [
    `${snapshot.authorization.hostname} only (plus www)`,
    `${snapshot.authorization.tier.toLowerCase()} tier`,
    snapshot.authorization.aggressive ? "tests that change data were explicitly allowed by the owner" : "no tests that change data",
  ].join(", ");

  const authorized: Draft = {
    subject: `Re: abuse notice ${noticeId} - authorized security assessment, traffic stopped/explained`,
    body: [
      `We have identified the traffic as part of an authorized security assessment for the owner of ${target}.`,
      `- Source IP: ${snapshot.run.egressIp || ip}, run id ${snapshot.run.id}, scan window ${window}, user agent ${userAgent}.`,
      `- Authorization: ${methodLabel(snapshot.ownership.method)} from the target owner, recorded ${draftTime(snapshot.ownership.verifiedAt, "[date/time]")}; evidence attached.`,
      `- Scope: ${scope}. Rate limit [x req/s], one active scan per worker, no DoS/volumetric testing.`,
      `- Action: ${action}.`,
      "We are the assessor acting for the site owner; we are not a third party. Our egress IPs are published to the customer and can be allowlisted. We are happy to join a call with the target owner. Our abuse log for this ticket will be retained for two years and can be provided on request.",
      "",
      `${name}, ${facts.abuseEmail}, ${phone}`,
    ].join("\n"),
  };

  // What a counter-notice may say about the run depends on where the run stands. It never
  // promises a pause that is not in place.
  const standing = standingSentence({ run: input.run ?? null, frozenFinishedAt: snapshot.run.finishedAt, stoppedAt: ticket.runStoppedAt });

  const counterNotice: Draft = {
    subject: `Re: abuse notice ${noticeId} - counter-notice`,
    body: [
      `We contest this notice. The traffic was an authorized assessment for the owner of ${target}, and the authorization record is attached. Please accept this as our counter-notice under your abuse procedure and tell us which form or address you require. We will provide any further documents on request. ${standing}`,
      "",
      `${name}, ${facts.abuseEmail}, ${phone}`,
    ].join("\n"),
  };

  return { acknowledgement, authorized, counterNotice };
}

/**
 * Where a run stands, as a counter-notice may describe it:
 *
 * waiting   queued or parked: it sends no traffic now
 * running   a worker has it
 * stopped   it ended on a stop order, or was cancelled
 * finished  it ended by itself
 *
 * `stopped` says that the ticket recorded a stop for the run.
 */
export type RunStanding = "waiting" | "running" | "stopped" | "finished";

export function runStanding(status: string, stopped: boolean): RunStanding {
  if (isWorkingRun(status)) return "running";
  if (isOpenRun(status)) return "waiting";
  return stopped || status === "CANCELLED" ? "stopped" : "finished";
}

/**
 * The sentence of the counter-notice about the run, per standing. A pause is only promised
 * while an open hold covers the run (`held`), and a stop only when one was ordered.
 * Without the run, the frozen record's end is all there is.
 */
export function standingSentence(input: {
  run: { status: string; finishedAt: Date | null; held?: boolean } | null;
  frozenFinishedAt: Date | string | null;
  stoppedAt: Date | null;
}): string {
  const { run, stoppedAt } = input;
  if (!run) {
    return input.frozenFinishedAt
      ? `The run ended at ${draftTime(input.frozenFinishedAt, "[time]")} and sends no further traffic.`
      : "[say where the run stands: waiting, running, stopped or ended, and since when]";
  }
  const standing = runStanding(run.status, Boolean(stoppedAt));
  if (standing === "waiting") {
    return run.held
      ? "The run is paused: it waits in line, sends no traffic and does not start until this is resolved."
      : "The run is waiting in line and sends no traffic at the moment. We can keep it from starting while this is resolved: tell us if you want that.";
  }
  if (standing === "running") {
    if (stoppedAt) return `A stop was ordered at ${draftTime(stoppedAt, "[time]")}: the run ends within ten minutes of that order and does not start again.`;
    return run.held
      ? "The run is being paused: it stops sending traffic within ten minutes and does not start again until this is resolved."
      : "The run is still in progress. We can pause it at once while this is resolved: tell us if you want that.";
  }
  if (standing === "stopped") return `The run was stopped at ${draftTime(stoppedAt ?? run.finishedAt, "[time]")} and sends no further traffic.`;
  return `The run ended at ${draftTime(run.finishedAt, "[time]")} and sends no further traffic.`;
}

// ---------------------------------------------------------------------------
// Holds
// ---------------------------------------------------------------------------

/** A hold that has been open this long becomes an attention item on the overview (Q&A S29). */
export const HOLD_ATTENTION_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The moment before which an open hold counts as old. */
export function oldHoldCutoff(now: Date): Date {
  return new Date(now.getTime() - HOLD_ATTENTION_DAYS * DAY_MS);
}

/** Has this hold been open longer than HOLD_ATTENTION_DAYS? */
export function isOldHold(createdAt: Date, now: Date): boolean {
  return createdAt.getTime() < oldHoldCutoff(now).getTime();
}

// ---------------------------------------------------------------------------
// Alerts to the abuse desk (sent by src/lib/abuse-alerts.ts)
// ---------------------------------------------------------------------------

/** The desk is reminded this long before a deadline when nobody has acknowledged the notice. */
export const DEADLINE_REMINDER_MS = 60 * 60 * 1000;
/** An alert that is this late is not sent any more, so old tickets do not fill the mailbox when the job is switched on. */
export const ALERT_WINDOW_MS = 24 * 60 * 60 * 1000;

export const ALERT_KINDS = ["created", "deadline"] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];

/** The audit action that records an alert. Its target is abuse:<reference>, so it shows on the ticket's timeline. */
export const ALERT_ACTIONS: Record<AlertKind, string> = {
  created: "abuse.ticket.alert.created",
  deadline: "abuse.ticket.alert.deadline",
};

export const ALERT_LABELS: Record<AlertKind, string> = {
  created: "Desk alerted by mail: new ticket",
  deadline: "Desk reminded by mail: deadline within the hour",
};

export type AlertTicket = {
  id: string;
  reference: string;
  status: string;
  createdAt: Date;
  receivedAt: Date;
  deadlineAt: Date | null;
  firstResponseAt: Date | null;
};

/**
 * The mails the desk is owed for this ticket at this moment, leaving aside whether they went out already.
 *
 * created   the ticket is open and was logged in the last 24 hours
 * deadline  the ticket is open, nobody acknowledged the notice, and its deadline is at most an hour
 *           away or passed less than 24 hours ago. A ticket that was logged inside that last hour
 *           gets no second mail: the first one names the deadline.
 */
export function dueAlerts(ticket: AlertTicket, now: Date): AlertKind[] {
  if (ticket.status === "closed") return [];
  const due: AlertKind[] = [];
  const age = now.getTime() - ticket.createdAt.getTime();
  if (age >= 0 && age <= ALERT_WINDOW_MS) due.push("created");
  if (ticket.deadlineAt && !ticket.firstResponseAt) {
    const left = ticket.deadlineAt.getTime() - now.getTime();
    const loggedInTime = ticket.createdAt.getTime() <= ticket.deadlineAt.getTime() - DEADLINE_REMINDER_MS;
    if (loggedInTime && left <= DEADLINE_REMINDER_MS && left >= -ALERT_WINDOW_MS) due.push("deadline");
  }
  return due;
}

export type AlertMail = {
  subject: string;
  title: string;
  paragraphs: string[];
  cta: { label: string; href: string };
  /** One mail per ticket and kind. */
  dedupeKey: string;
  /** After this moment the mail says nothing useful any more and is not sent. */
  expiresAt: Date;
};

/**
 * The mail for one alert: the ticket reference, the times and a link to the ticket.
 * Nothing from the notice and nothing about a customer or a target, on purpose: the
 * mailbox of the desk is not the place for either, and the ticket has it all.
 */
export function alertMail(kind: AlertKind, ticket: AlertTicket): AlertMail {
  const cta = { label: "Open the ticket", href: `/admin/abuse/${ticket.id}` };
  const dedupeKey = `abuse-alert:${ticket.id}:${kind}`;
  const deadline = ticket.deadlineAt ? draftTime(ticket.deadlineAt, "") : "";
  if (kind === "deadline") {
    return {
      subject: `Abuse ticket ${ticket.reference} is due ${deadline || "soon"}`,
      title: `Ticket ${ticket.reference} is not acknowledged yet`,
      paragraphs: [
        `Abuse ticket ${ticket.reference} must be answered by ${deadline || "its deadline"}, and nobody has acknowledged the notice yet.`,
        "Send the acknowledgement to the sender and record it on the ticket. This reminder is sent once.",
      ],
      cta,
      dedupeKey,
      expiresAt: new Date((ticket.deadlineAt ?? ticket.createdAt).getTime() + ALERT_WINDOW_MS),
    };
  }
  return {
    subject: `New abuse ticket ${ticket.reference}`,
    title: `New abuse ticket ${ticket.reference}`,
    paragraphs: [
      `A notice was logged on the abuse desk as ticket ${ticket.reference}. It was received ${draftTime(ticket.receivedAt, "at an unknown time")}.`,
      deadline ? `It must be answered by ${deadline}.` : "No deadline is on the ticket. Treat it as urgent and ask the sender for the exact deadline.",
      "Open the ticket to find the run, acknowledge the notice and stop what it is about. This mail leaves out the notice itself and everything about the customer on purpose.",
    ],
    cta,
    dedupeKey,
    expiresAt: new Date(ticket.createdAt.getTime() + ALERT_WINDOW_MS),
  };
}

/**
 * The desk's mail when mailbox codes for a domain pause for the first time within 24 hours (S4 of
 * docs/SIMULATION-OPEN-DECISIONS.md). It goes the way of the ticket alerts, and like them it names
 * no domain and no customer: the link leads to the staff record of the domain, which has both. The
 * third pause within 24 hours opens a ticket, and that brings the "new ticket" mail.
 */
export function mailboxPauseAlertMail(input: { pauseId: string; recordHref: string; until: Date; wrongTries: number; ownersTold: number; now: Date }): AlertMail {
  const told =
    input.ownersTold === 0
      ? "No account holds a valid verification of the domain, so nobody but the desk was told."
      : input.ownersTold === 1
        ? "The account that holds a valid verification of the domain was told."
        : `The ${input.ownersTold} accounts that hold a valid verification of the domain were told.`;
  return {
    subject: "Mailbox codes paused for a domain",
    title: "Mailbox codes for a domain are paused",
    paragraphs: [
      `${input.wrongTries} wrong mailbox codes were entered for one domain within 24 hours, so mailbox codes for that domain are paused until ${draftTime(input.until, "the end of the pause")}. Somebody may be guessing codes for a site that is not theirs.`,
      `The other ways to verify keep working. ${told}`,
      "Open the record to see which accounts entered the codes and from which addresses. A third pause within 24 hours lasts 24 hours and opens a ticket. This mail leaves out the domain and everything about the customer on purpose.",
    ],
    cta: { label: "Open the record", href: input.recordHref },
    dedupeKey: `mailbox-pause:${input.pauseId}`,
    expiresAt: new Date(input.now.getTime() + ALERT_WINDOW_MS),
  };
}

// ---------------------------------------------------------------------------
// The provider export
// ---------------------------------------------------------------------------

/** "Log fields (minimum)" from docs/ABUSE-RESPONSE.md, in that order. */
export const LOG_FIELDS = [
  "ticket_id",
  "received_at",
  "channel",
  "sender",
  "provider_notice_id",
  "deadline_at",
  "source_ip",
  "target",
  "run_id",
  "nature",
  "raw_message_ref",
  "first_response_at",
  "action_taken",
  "run_stopped_at",
  "authorization_type",
  "authorization_at",
  "evidence_ref",
  "resolution",
  "resolved_at",
  "closed_by",
  "provider_confirmed",
  "notes",
] as const;

export type LogField = (typeof LOG_FIELDS)[number];

export type LogTicket = {
  id: string;
  reference: string;
  receivedAt: Date;
  channel: string;
  sender: string;
  providerNoticeId: string | null;
  deadlineAt: Date | null;
  sourceIp: string | null;
  target: string | null;
  runId: string | null;
  nature: string;
  rawMessage: string | null;
  firstResponseAt: Date | null;
  actionTaken: string | null;
  runStoppedAt: Date | null;
  authorizationType: string | null;
  authorizationAt: Date | null;
  evidenceRef: string | null;
  resolution: string | null;
  resolvedAt: Date | null;
  closedBy: string | null;
  providerConfirmed: boolean;
  notes: string | null;
};

/** One ticket as the 22 minimum log fields. `baseUrl` makes the raw-message reference a link. */
export function logRow(ticket: LogTicket, baseUrl: string): Record<LogField, string> {
  return {
    ticket_id: ticket.reference,
    received_at: iso(ticket.receivedAt) || "",
    channel: ticket.channel,
    sender: ticket.sender,
    provider_notice_id: ticket.providerNoticeId || "",
    deadline_at: iso(ticket.deadlineAt) || "",
    source_ip: ticket.sourceIp || "",
    target: ticket.target || "",
    run_id: ticket.runId || "",
    nature: ticket.nature,
    raw_message_ref: ticket.rawMessage ? `${baseUrl}/admin/abuse/${ticket.id}/export` : "",
    first_response_at: iso(ticket.firstResponseAt) || "",
    action_taken: ticket.actionTaken || "",
    run_stopped_at: iso(ticket.runStoppedAt) || "",
    authorization_type: ticket.authorizationType || "",
    authorization_at: iso(ticket.authorizationAt) || "",
    evidence_ref: ticket.evidenceRef || "",
    resolution: ticket.resolution || "",
    resolved_at: iso(ticket.resolvedAt) || "",
    closed_by: ticket.closedBy || "",
    provider_confirmed: ticket.providerConfirmed ? "yes" : "no",
    notes: ticket.notes || "",
  };
}

/**
 * One CSV cell. A value that a spreadsheet would run as a formula (it starts with
 * = + - @, a tab or a carriage return) gets a leading apostrophe, because the sender,
 * the target and the notes of an abuse notice are written by strangers.
 */
export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  if (/[",\r\n]/.test(text)) text = `"${text.replaceAll('"', '""')}"`;
  return text;
}

export function toCsv(header: readonly string[], rows: ReadonlyArray<ReadonlyArray<unknown>>): string {
  const lines = [header.map(csvCell).join(",")];
  for (const row of rows) lines.push(row.map(csvCell).join(","));
  return `${lines.join("\r\n")}\r\n`;
}

/** The ticket log as CSV: one line per ticket, the minimum fields as columns. */
export function ticketsCsv(tickets: LogTicket[], baseUrl: string): string {
  return toCsv(
    LOG_FIELDS,
    tickets.map((ticket) => {
      const row = logRow(ticket, baseUrl);
      return LOG_FIELDS.map((field) => row[field]);
    }),
  );
}
