// Domain ownership verification: the service behind /domains, the admin
// verifications page, the run-start re-check and the expiry job.
//
// Rules live in verification-core.ts, the network in verification-net.ts, the
// signed-authorization flow in verification-manual.ts and mail in verification-mail.ts.
//
// What other areas import from here (tests/CONTRACT.md section 5):
//   recheckOwnership(domainId)       is this domain still proven, right now?
//   currentOwnershipProof(domainId)  the proof record behind a verified domain
//   runVerificationJobs()            scheduler job "verification"

import type { Domain, DomainVerification, OwnershipProof, Prisma } from "@prisma/client";
import { createTicket } from "@/app/admin/abuse/data";
import { mailboxPauseAlertMail } from "@/lib/abuse";
import { alertTicketCreated } from "@/lib/abuse-alerts";
import { abuseEmail } from "@/lib/abuse-contact";
import { audit, customerActor } from "@/lib/audit";
import { prisma } from "@/lib/db";
import { devFlag, isLocalDeployment } from "@/lib/dev-flags";
import { notify } from "@/lib/notifications";
import type { RequestMeta } from "@/lib/request-meta";
import {
  CODE_MAX_ATTEMPTS,
  CODE_TTL_MINUTES,
  EXPIRY_REMINDER_DAYS,
  FILE_MAX_BYTES,
  MAILBOX_LONG_PAUSE_HOURS,
  MAILBOX_PAUSE_MINUTES,
  META_NAME,
  PAGE_MAX_BYTES,
  WELL_KNOWN_PATH,
  checkHost,
  codeRequestRefusal,
  evidenceHash,
  extractMetaValues,
  fileMatches,
  fileUrl,
  generateCode,
  hashCode,
  isMailProviderDomain,
  metaTag,
  normalizeCode,
  parseRoleMailbox,
  pauseAfterWrongTry,
  proofScope,
  publishValue,
  safeEqual,
  sha256Hex,
  txtRecordName,
  txtValues,
  validUntilFrom,
  type HostRefusal,
} from "@/lib/verification-core";
import { sendVerificationMail } from "@/lib/verification-mail";
import { fetchSite, lookupTxt, netConfigFromEnv, resolvePublic, type FetchResult, type NetConfig } from "@/lib/verification-net";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** Domains an account can have at one time. Removing one frees a place. */
export const MAX_DOMAINS_PER_ACCOUNT = 50;
/** Rows an account can ever hold, removed ones included: removing keeps the row and its evidence. */
const MAX_DOMAIN_ROWS_PER_ACCOUNT = 500;

export type Account = { id: string; email: string | null };

export type LiveMethod = "dns" | "file" | "meta";

/**
 * The five ways to prove control, under the one name each has everywhere a customer
 * or staff reads it: the tabs on /domains, the proof record, mail and the admin console.
 */
export const METHOD_NAMES = {
  dns: "DNS record",
  file: "File on the site",
  meta: "Meta tag",
  email: "Role mailbox",
  manual: "Signed authorization",
} as const;

const METHOD_PHRASES: Record<string, string> = {
  dns: "a DNS record",
  file: "a file on the site",
  meta: "a meta tag",
  email: "a role mailbox",
  manual: "a signed authorization",
  dev: "the local development switch",
};

export function methodLabel(method: string | null | undefined): string {
  if (method === "dev") return "Local development";
  return (method && (METHOD_NAMES as Record<string, string>)[method]) || "Unknown method";
}

/** The method inside a sentence: "Proven by a DNS record." */
export function methodPhrase(method: string | null | undefined): string {
  return (method && METHOD_PHRASES[method]) || "an unknown method";
}

export function isLiveMethod(method: string | null | undefined): method is LiveMethod {
  return method === "dns" || method === "file" || method === "meta";
}

/** The reserved .test zone is accepted on a local deployment only (seed data and the test stack use it). */
export function hostPolicy() {
  return { allowTestTld: isLocalDeployment() };
}

function accountEmail(account: Account) {
  return (account.email || "unknown").toLowerCase();
}

function clip(value: string | null | undefined, max = 190) {
  return value ? value.slice(0, max) : null;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export function formatDay(date: Date) {
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

/**
 * "14:32 UTC": the time of day of a moment within the next day. Rounded up to the whole minute, so
 * that the moment has passed once the clock shows that time.
 */
export function formatClock(date: Date) {
  return `${new Date(Math.ceil(date.getTime() / 60_000) * 60_000).toISOString().slice(11, 16)} UTC`;
}

// -------------------------------------------------------------------- state

export type DomainState = "pending" | "verified" | "expired" | "revoked";

/** What the stored row means today. A verified row whose date has passed counts as expired at once. */
export function domainState(domain: Pick<Domain, "status" | "expiresAt">, now = new Date()): DomainState {
  if (domain.status === "REVOKED") return "revoked";
  if (domain.status === "EXPIRED") return "expired";
  if (domain.status === "VERIFIED") return domain.expiresAt && domain.expiresAt > now ? "verified" : "expired";
  return "pending";
}

/** What the customer publishes for the DNS, file and meta methods. Stable, so it can always be shown again (D2). */
export function publishInfo(domain: Pick<Domain, "id" | "hostname" | "verificationVersion">) {
  const value = publishValue(domain.id, domain.verificationVersion);
  return {
    value,
    txtName: txtRecordName(domain.hostname),
    fileUrl: fileUrl(domain.hostname),
    filePath: WELL_KNOWN_PATH,
    pageUrl: `https://${domain.hostname}/`,
    metaName: META_NAME,
    metaTag: metaTag(value),
  };
}

/** The proof behind a domain that is verified today: the newest one that is neither revoked nor past its date. */
export async function currentOwnershipProof(domainId: string): Promise<OwnershipProof | null> {
  return prisma.ownershipProof.findFirst({
    where: { domainId, revokedAt: null, validUntil: { gt: new Date() } },
    orderBy: { verifiedAt: "desc" },
  });
}

// -------------------------------------------------------------- add a domain

/**
 * A domain the customer took out of the account. The row stays where it is, with its
 * proofs, attempts and uploads, because it is the evidence behind runs that were made.
 * For the customer it no longer exists. The mark lives in Domain.evidence.removedAt.
 */
export function isRemovedDomain(domain: Pick<Domain, "evidence">): boolean {
  return typeof asRecord(domain.evidence).removedAt === "string";
}

/** A domain of this account that the customer can still see and act on, or null. */
export async function findOwnDomain(userId: string, domainId: string): Promise<Domain | null> {
  if (!domainId) return null;
  const domain = await prisma.domain.findFirst({ where: { id: domainId, userId } });
  return domain && !isRemovedDomain(domain) ? domain : null;
}

/** The domains of an account as the customer sees them: without the removed ones. */
export async function domainsOfAccount(userId: string): Promise<Domain[]> {
  const rows = await prisma.domain.findMany({ where: { userId }, orderBy: { createdAt: "desc" } });
  return rows.filter((row) => !isRemovedDomain(row));
}

export type AddDomainResult =
  | { ok: true; domain: Domain; created: boolean }
  | { ok: false; error: HostRefusal | "private" | "limit" | "limit-rows" };

export async function addDomain(input: { user: Account; hostname: unknown; meta: RequestMeta }): Promise<AddDomainResult> {
  const check = checkHost(input.hostname, hostPolicy());
  if (!check.ok) return { ok: false, error: check.reason };

  const key = { userId_hostname: { userId: input.user.id, hostname: check.host } };
  const existing = await prisma.domain.findUnique({ where: key });
  if (existing && !isRemovedDomain(existing)) return { ok: true, domain: existing, created: false };

  const rows = await prisma.domain.findMany({ where: { userId: input.user.id }, select: { evidence: true } });
  if (rows.filter((row) => !isRemovedDomain(row)).length >= MAX_DOMAINS_PER_ACCOUNT) return { ok: false, error: "limit" };
  if (!existing && rows.length >= MAX_DOMAIN_ROWS_PER_ACCOUNT) return { ok: false, error: "limit-rows" };

  // A name that already points at a private or reserved address is refused here (D5).
  // A name that does not resolve yet, or cannot be looked up right now, is checked again at every verification.
  const addresses = await hostAddresses(check.host, netConfigFromEnv());
  if (!addresses.ok && addresses.error === "private") return { ok: false, error: "private" };

  if (existing) {
    // Added again after it was removed. The same row comes back, not verified: the history of
    // this host in this account, and the code limits that are counted on it, carry on.
    const before = asRecord(existing.evidence);
    const restored = await prisma.domain.update({
      where: { id: existing.id },
      data: { status: "PENDING", evidence: { restoredAt: new Date().toISOString(), removedBefore: before.removedAt ?? null } as Prisma.InputJsonValue },
    });
    await audit({
      actor: customerActor(input.user.email),
      action: "domain.add",
      target: `domain:${restored.id}`,
      userId: input.user.id,
      ip: input.meta.ip,
      userAgent: input.meta.userAgent,
      meta: { hostname: restored.hostname, restored: true },
    });
    return { ok: true, domain: restored, created: true };
  }

  let domain: Domain;
  try {
    domain = await prisma.domain.create({ data: { userId: input.user.id, hostname: check.host, status: "PENDING" } });
  } catch (error) {
    // Two submits at once: the unique key decides, the second one finds the row.
    const raced = await prisma.domain.findUnique({ where: key });
    if (raced) return { ok: true, domain: raced, created: false };
    throw error;
  }
  await audit({
    actor: customerActor(input.user.email),
    action: "domain.add",
    target: `domain:${domain.id}`,
    userId: input.user.id,
    ip: input.meta.ip,
    userAgent: input.meta.userAgent,
    meta: { hostname: domain.hostname },
  });
  return { ok: true, domain, created: true };
}

// ----------------------------------------------------------- remove a domain

const OPEN_RUN_STATUSES = ["QUEUED", "PENDING_VERIFICATION", "RUNNING", "REPORTING"] as const;

/** Assessments that keep a domain in the account: queued, waiting for a proof, or being worked on. */
export async function openRunsOfDomain(domainId: string) {
  return prisma.run.findMany({
    where: { domainId, status: { in: [...OPEN_RUN_STATUSES] } },
    select: { id: true, status: true },
    orderBy: { queuedAt: "asc" },
    take: 20,
  });
}

export type RemoveDomainResult = { ok: true; proofIds: string[] } | { ok: false; error: "domain" | "in-use" };

/**
 * The customer takes a domain out of the account, and with that gives up its verification (D18).
 *
 * Nothing is deleted. The row is marked removed and no longer counts for the limit of
 * domains. Its ownership proofs stay and are marked revoked by the customer, and its
 * attempts, uploads and the authorization records of its runs stay as they are: they are
 * the evidence the abuse desk needs. The value to publish changes, so a record, file or
 * tag that is still in place proves nothing later. Refused while a run for the domain is open.
 */
export async function removeDomain(input: { domain: Pick<Domain, "id">; user: Account; meta: RequestMeta }): Promise<RemoveDomainResult> {
  const { user, meta } = input;
  const actor = customerActor(user.email);
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    // The domain row first, like every change to what is proven about a domain: a code that is
    // entered or an approval that lands at the same moment waits for this and then finds it removed.
    await tx.domain.updateMany({ where: { id: input.domain.id, userId: user.id }, data: { verificationVersion: { increment: 0 } } });
    const domain = await tx.domain.findFirst({ where: { id: input.domain.id, userId: user.id } });
    if (!domain || isRemovedDomain(domain)) return { ok: false as const, error: "domain" as const };
    if ((await tx.run.count({ where: { domainId: domain.id, status: { in: [...OPEN_RUN_STATUSES] } } })) > 0) return { ok: false as const, error: "in-use" as const };

    const proofs = await tx.ownershipProof.findMany({ where: { domainId: domain.id, revokedAt: null, validUntil: { gt: now } }, select: { id: true } });
    const proofIds = proofs.map((proof) => proof.id);
    if (proofIds.length) {
      await tx.ownershipProof.updateMany({
        where: { id: { in: proofIds } },
        data: { revokedAt: now, revokedBy: actor, revokedReason: "The customer removed the domain from the account." },
      });
    }
    // Whatever was still open ends here: a code, a check, a signed authorization that waited for review.
    // "closed", not "rejected": staff decided nothing, and the customer is not told a document was refused.
    await tx.domainVerification.updateMany({
      where: { domainId: domain.id, usedAt: null, method: "manual" },
      data: { usedAt: now, lastError: "closed: Withdrawn when the customer removed the domain from the account." },
    });
    await tx.domainVerification.updateMany({
      where: { domainId: domain.id, usedAt: null },
      data: { usedAt: now, lastError: "closed: the domain was removed from the account" },
    });
    await tx.domain.update({
      where: { id: domain.id },
      data: {
        status: "PENDING",
        verificationVersion: { increment: 1 },
        verifiedAt: null,
        expiresAt: null,
        verifiedMethod: null,
        evidence: {
          removedAt: now.toISOString(),
          removedBy: actor,
          statusBefore: domain.status,
          methodBefore: domain.verifiedMethod,
          verifiedAtBefore: domain.verifiedAt ? domain.verifiedAt.toISOString() : null,
          validUntilBefore: domain.expiresAt ? domain.expiresAt.toISOString() : null,
        } as Prisma.InputJsonValue,
      },
    });
    await audit({
      tx,
      actor,
      action: "domain.remove",
      target: `domain:${domain.id}`,
      userId: user.id,
      ip: meta.ip,
      userAgent: meta.userAgent,
      meta: { hostname: domain.hostname, statusBefore: domain.status, proofIds },
    });
    return { ok: true as const, proofIds };
  });
}

/**
 * Hosts for which more than one account holds a valid verification today (D19). Allowed,
 * because an agency and its client may both test a site, but staff should see it.
 */
export async function sharedHosts(now = new Date()) {
  const groups = await prisma.domain.groupBy({
    by: ["hostname"],
    where: { status: "VERIFIED", expiresAt: { gt: now } },
    _count: { _all: true },
    having: { hostname: { _count: { gt: 1 } } },
    orderBy: { hostname: "asc" },
    take: 50,
  });
  if (groups.length === 0) return [];
  const rows = await prisma.domain.findMany({
    where: { hostname: { in: groups.map((group) => group.hostname) }, status: "VERIFIED", expiresAt: { gt: now } },
    include: { user: { select: { email: true } } },
    orderBy: [{ hostname: "asc" }, { verifiedAt: "asc" }],
  });
  return groups.map((group) => ({ hostname: group.hostname, holders: rows.filter((row) => row.hostname === group.hostname) }));
}

/** The other accounts that hold a valid verification of the same host today. For the staff record of one domain. */
export async function otherHolders(domain: Pick<Domain, "id" | "hostname">, now = new Date()) {
  return prisma.domain.findMany({
    where: { hostname: domain.hostname, id: { not: domain.id }, status: "VERIFIED", expiresAt: { gt: now } },
    include: { user: { select: { email: true } } },
    orderBy: { verifiedAt: "asc" },
    take: 20,
  });
}

// --------------------------------------------------------------- live checks

/**
 * Why a check did not verify. Each one is a message key on /domains, so the customer
 * reads what we received: nothing at all, a refusal, "not found", other content, or a
 * redirect we do not follow.
 */
export type CheckError =
  | "host"
  | "lookup"
  | "private"
  | "no-address"
  | "https-refused"
  | "https-timeout"
  | "tls"
  | "redirect"
  | "redirect-insecure"
  | "redirect-many"
  | "redirect-bad"
  | "server"
  | "dns-missing"
  | "dns-mismatch"
  | "file-blocked"
  | "file-missing"
  | "file-status"
  | "file-mismatch"
  | "meta-blocked"
  | "meta-status"
  | "meta-missing"
  | "meta-mismatch";

type CheckFailure = { ok: false; transient: boolean; error: CheckError; detail: string };
type CheckSuccess = { ok: true; method: LiveMethod; evidence: Record<string, unknown> };
type HostAddresses = { host: string[]; www: string[] };

/** Addresses of the host and of its www form. Refused as soon as one of them is not public (D5). */
async function hostAddresses(host: string, config: NetConfig): Promise<{ ok: true; addresses: HostAddresses } | CheckFailure> {
  const [apex, www] = await Promise.all([resolvePublic(host, config), resolvePublic(`www.${host}`, config)]);
  for (const result of [apex, www]) {
    if (result.ok) continue;
    return result.kind === "blocked-address"
      ? { ok: false, transient: false, error: "private", detail: result.detail }
      : { ok: false, transient: true, error: "lookup", detail: result.detail };
  }
  return { ok: true, addresses: { host: apex.ok ? apex.addresses : [], www: www.ok ? www.addresses : [] } };
}

/**
 * D5 for the two methods that fetch nothing (role mailbox, signed authorization): the
 * host and its www form must not point at a private, loopback, link-local or otherwise
 * reserved address. A host without any address passes: there is nothing to reach.
 * ok: false with transient: true means the lookup itself failed, which decides nothing.
 */
export async function publicAddressCheck(host: string): Promise<{ ok: true; addresses: HostAddresses } | { ok: false; transient: boolean; error: "private" | "lookup"; detail: string }> {
  const resolved = await hostAddresses(host, netConfigFromEnv());
  if (resolved.ok) return resolved;
  return { ok: false, transient: resolved.transient, error: resolved.error === "private" ? "private" : "lookup", detail: resolved.detail };
}

function fetchFailure(result: Extract<FetchResult, { ok: false }>): CheckFailure {
  if (result.kind === "redirect") {
    const error: CheckError =
      result.redirect === "insecure" ? "redirect-insecure" : result.redirect === "too-many" ? "redirect-many" : result.redirect === "unreadable" ? "redirect-bad" : "redirect";
    return { ok: false, transient: false, error, detail: result.detail };
  }
  const map: Record<Exclude<typeof result.kind, "redirect">, { error: CheckError; transient: boolean }> = {
    "no-address": { error: "no-address", transient: false },
    "blocked-address": { error: "private", transient: false },
    "lookup-failed": { error: "lookup", transient: true },
    // No answer over HTTPS. It may come back, so a run that is about to start waits; the customer is told what it usually means.
    connect: { error: "https-refused", transient: true },
    timeout: { error: "https-timeout", transient: true },
    tls: { error: "tls", transient: true },
  };
  return { ok: false, ...map[result.kind], detail: result.detail };
}

/** The site answered, but not with the page we asked for. The status says which of the four it is. */
function statusFailure(what: "file" | "meta", status: number, url: string): CheckFailure {
  const detail = `${url} answered with status ${status}.`;
  if (status >= 500 || status === 429) return { ok: false, transient: true, error: "server", detail };
  // A firewall or bot protection that turns our request away is not a missing file.
  if (status === 401 || status === 403 || status === 451) return { ok: false, transient: false, error: `${what}-blocked`, detail };
  if (what === "file" && (status === 404 || status === 410)) return { ok: false, transient: false, error: "file-missing", detail };
  return { ok: false, transient: false, error: `${what}-status`, detail };
}

/**
 * Look for the published value on the internet, right now.
 * transient: true means we could not look (try again). transient: false means we looked and it is not there.
 */
async function liveCheck(domain: Pick<Domain, "id" | "hostname" | "verificationVersion">, method: LiveMethod, config: NetConfig): Promise<CheckSuccess | CheckFailure> {
  const info = publishInfo(domain);
  const host = domain.hostname;
  const checkedAt = new Date().toISOString();

  const resolved = await hostAddresses(host, config);
  if (!resolved.ok) return resolved;
  const addresses = resolved.addresses;

  if (method === "dns") {
    const txt = await lookupTxt(info.txtName, config);
    if (!txt.ok) return { ok: false, transient: true, error: "lookup", detail: txt.detail };
    const values = txtValues(txt.records);
    if (values.length === 0) return { ok: false, transient: false, error: "dns-missing", detail: `There is no TXT record at ${info.txtName}.` };
    if (!values.includes(info.value)) {
      return { ok: false, transient: false, error: "dns-mismatch", detail: `The TXT record at ${info.txtName} does not carry the expected value.` };
    }
    return {
      ok: true,
      method,
      evidence: {
        recordName: info.txtName,
        expected: info.value,
        records: values.slice(0, 20).map((value) => value.slice(0, 300)),
        resolver: config.dnsServers?.length ? "configured" : "system",
        addresses,
        checkedAt,
      },
    };
  }

  // The site itself is the bare host. When the bare host has no address, or gives no answer
  // over HTTPS, the www form is asked instead (fetchSite): the proof covers both names.
  const tryWww = addresses.www.length > 0;

  if (method === "file") {
    const fetched = await fetchSite({ host, path: WELL_KNOWN_PATH, maxBytes: FILE_MAX_BYTES, config, tryWww });
    const result = fetched.result;
    if (!result.ok) return fetchFailure(result);
    if (result.status !== 200) return statusFailure("file", result.status, result.finalUrl);
    if (result.truncated || !fileMatches(result.body, info.value)) {
      return { ok: false, transient: false, error: "file-mismatch", detail: `The file at ${result.finalUrl} does not contain the expected value on a line of its own.` };
    }
    return {
      ok: true,
      method,
      evidence: {
        url: fetched.url,
        finalUrl: result.finalUrl,
        status: result.status,
        contentType: result.contentType,
        content: result.body.slice(0, 2000),
        contentSha256: sha256Hex(result.body),
        connectedTo: result.address,
        hops: result.hops,
        ...(fetched.fallback ? { fallback: fetched.fallback } : {}),
        expected: info.value,
        addresses,
        checkedAt,
      },
    };
  }

  const fetched = await fetchSite({ host, path: "/", maxBytes: PAGE_MAX_BYTES, config, tryWww });
  const result = fetched.result;
  if (!result.ok) return fetchFailure(result);
  if (result.status !== 200) return statusFailure("meta", result.status, result.finalUrl);
  const found = extractMetaValues(result.body);
  if (found.length === 0) return { ok: false, transient: false, error: "meta-missing", detail: `The head of ${result.finalUrl} has no ${META_NAME} meta tag.` };
  if (!found.includes(info.value)) return { ok: false, transient: false, error: "meta-mismatch", detail: `The ${META_NAME} meta tag at ${result.finalUrl} does not carry the expected value.` };
  return {
    ok: true,
    method,
    evidence: {
      url: fetched.url,
      finalUrl: result.finalUrl,
      status: result.status,
      tag: info.metaTag,
      found: found.slice(0, 5).map((value) => value.slice(0, 300)),
      connectedTo: result.address,
      hops: result.hops,
      ...(fetched.fallback ? { fallback: fetched.fallback } : {}),
      expected: info.value,
      addresses,
      checkedAt,
    },
  };
}

// ------------------------------------------------------------ record a proof

/**
 * The one place where a domain becomes verified. Writes the immutable OwnershipProof (D7),
 * moves the domain to VERIFIED for 90 days, closes the attempt row and writes the audit row,
 * all in one transaction.
 */
export async function completeVerification(input: {
  domain: Pick<Domain, "id" | "hostname" | "userId">;
  owner: Account;
  method: string;
  evidence: Record<string, unknown>;
  /** IP and user agent of the customer whose action proved ownership. */
  meta: RequestMeta;
  /** The DomainVerification row this success belongs to. With `exclusive` it can be used only once. */
  attempt?: { id: string; exclusive?: boolean };
  /**
   * Count the 90 days from this earlier moment instead of from now. For a signed statement
   * whose own words set the start (statement version 1: the date of signature).
   */
  validFrom?: Date;
  audit: { actor: string; action: string; ip: string | null; userAgent: string | null; meta?: Record<string, unknown> };
}): Promise<OwnershipProof | null> {
  const verifiedAt = new Date();
  const validUntil = validUntilFrom(input.validFrom && input.validFrom < verifiedAt ? input.validFrom : verifiedAt);
  const evidence = { method: input.method, hostname: input.domain.hostname, ...input.evidence };

  return prisma.$transaction(async (tx) => {
    // Every transaction that changes what is proven about a domain takes the domain row first.
    // Two of them at once (a new code requested while the old one is entered, an approval during
    // a withdrawal) then wait for each other in one order. This write changes no value.
    await tx.domain.updateMany({ where: { id: input.domain.id }, data: { verificationVersion: { increment: 0 } } });
    // A domain the customer removed in the meantime is not verified behind their back.
    const current = await tx.domain.findUnique({ where: { id: input.domain.id }, select: { evidence: true } });
    if (!current || isRemovedDomain(current)) return null;
    if (input.attempt) {
      const closed = await tx.domainVerification.updateMany({
        where: { id: input.attempt.id, ...(input.attempt.exclusive ? { usedAt: null } : {}) },
        data: { usedAt: verifiedAt, verifiedAt, lastError: null, evidence: evidence as Prisma.InputJsonValue },
      });
      if (input.attempt.exclusive && closed.count === 0) return null;
    }
    const proof = await tx.ownershipProof.create({
      data: {
        domainId: input.domain.id,
        userId: input.owner.id,
        accountEmail: accountEmail(input.owner),
        hostname: input.domain.hostname,
        method: input.method,
        evidence: evidence as Prisma.InputJsonValue,
        evidenceHash: evidenceHash(evidence),
        scope: proofScope(input.domain.hostname) as Prisma.InputJsonValue,
        ip: input.meta.ip,
        userAgent: clip(input.meta.userAgent),
        verifiedAt,
        validUntil,
      },
    });
    await tx.domain.update({
      where: { id: input.domain.id },
      data: {
        status: "VERIFIED",
        method: input.method,
        verifiedMethod: input.method,
        verifiedAt,
        expiresAt: validUntil,
        evidence: { proofId: proof.id, method: input.method, verifiedAt: verifiedAt.toISOString() },
      },
    });
    await audit({
      tx,
      actor: input.audit.actor,
      action: input.audit.action,
      target: `domain:${input.domain.id}`,
      userId: input.owner.id,
      ip: input.audit.ip,
      userAgent: input.audit.userAgent,
      meta: { hostname: input.domain.hostname, method: input.method, proofId: proof.id, validUntil: validUntil.toISOString(), ...(input.audit.meta || {}) },
    });
    return proof;
  });
}

/**
 * Tell the account something in the portal, and by mail when `email` is true (D16).
 * The body is one self-contained paragraph: the mail shows exactly that text and a
 * button to `href`. A notice that fails never undoes what already happened.
 */
async function tellOwner(input: { userId: string; kind: string; title: string; body: string; href: string; email?: boolean }) {
  try {
    await notify({ userId: input.userId, kind: input.kind, title: input.title, body: input.body, href: input.href, email: input.email === true });
  } catch (error) {
    console.error("[verification] notification failed:", error instanceof Error ? error.message : error);
  }
}

export { tellOwner as tellDomainOwner };

/** "1 assessment", "3 assessments". */
export function countAssessments(count: number) {
  return `${count} assessment${count === 1 ? "" : "s"}`;
}

// ---------------------------------------------------- runs that wait or run
//
// The run area owns what happens to runs. It is loaded when it is needed, not at the
// top of this file: it asks this module about ownership, and two modules that load
// each other at start-up help nobody.

/** D4: runs that were parked for this domain take their old place in the queue again. */
async function resumeParkedRuns(domainId: string): Promise<string[]> {
  try {
    const { resumeRunsForDomain } = await import("@/lib/run-lifecycle");
    return (await resumeRunsForDomain(domainId)).resumed;
  } catch (error) {
    // The domain is verified either way. The run page still offers the customer a way forward.
    console.error(`[verification] parked runs of domain ${domainId} were not resumed:`, error instanceof Error ? error.message : error);
    return [];
  }
}

/** D6: when a proof is withdrawn, open runs for the domain end at no charge. */
async function cancelOpenRuns(input: { domainId: string; reason: string; actor: string }): Promise<string[]> {
  try {
    const { cancelRunsForDomain } = await import("@/lib/run-lifecycle");
    return (await cancelRunsForDomain(input)).cancelled;
  } catch (error) {
    // The withdrawal stands, and the re-check at run start refuses a withdrawn domain anyway.
    console.error(`[verification] open runs of domain ${input.domainId} were not cancelled:`, error instanceof Error ? error.message : error);
    return [];
  }
}

/** Runs that wait for this domain to be verified again. Shown on /domains so the customer knows what depends on it. */
export async function parkedRuns(domainId: string) {
  return prisma.run.findMany({
    where: { domainId, status: "PENDING_VERIFICATION" },
    select: { id: true, tier: true, updatedAt: true },
    orderBy: { queuedAt: "asc" },
    take: 20,
  });
}

/**
 * What follows every successful verification, whatever the method: parked runs return
 * to the queue and the customer is told. Pass `notice` for a success the customer did
 * not cause in this very request (a staff approval), which is then also mailed.
 */
export async function afterVerified(
  domain: Pick<Domain, "id" | "hostname" | "userId">,
  proof: OwnershipProof,
  notice?: { kind: string; title: string; lead: string },
): Promise<{ resumed: string[] }> {
  const resumed = await resumeParkedRuns(domain.id);
  if (resumed.length) {
    // Kept with the domain, so the page can still say it when the customer looks later.
    await prisma.domain
      .updateMany({
        where: { id: domain.id, status: "VERIFIED" },
        data: { evidence: { proofId: proof.id, method: proof.method, verifiedAt: proof.verifiedAt.toISOString(), resumedRuns: resumed, resumedAt: new Date().toISOString() } },
      })
      .catch((error: unknown) => console.error("[verification] resumed runs were not recorded:", error instanceof Error ? error.message : error));
  }
  const back = resumed.length ? ` ${countAssessments(resumed.length)} that waited for this proof ${resumed.length === 1 ? "is" : "are"} back in the queue.` : "";
  await tellOwner({
    userId: domain.userId,
    kind: notice?.kind ?? "verification",
    title: notice?.title ?? `${domain.hostname} verified`,
    body: `${notice?.lead ?? `Proven by ${methodPhrase(proof.method)}.`} The verification is valid until ${formatDay(proof.validUntil)}.${back}`,
    href: `/domains?domain=${domain.id}`,
    email: Boolean(notice),
  });
  return { resumed };
}

// ---------------------------------------------------------- DNS, file, meta

async function openAttempt(domain: Pick<Domain, "id">, method: string, value: string, meta: RequestMeta): Promise<DomainVerification> {
  const open = await prisma.domainVerification.findFirst({ where: { domainId: domain.id, method, usedAt: null }, orderBy: { createdAt: "desc" } });
  if (open) {
    return prisma.domainVerification.update({
      where: { id: open.id },
      data: { attempts: { increment: 1 }, ip: meta.ip, userAgent: clip(meta.userAgent) },
    });
  }
  return prisma.domainVerification.create({
    data: {
      domainId: domain.id,
      method,
      tokenHash: sha256Hex(value),
      expiresAt: new Date(Date.now() + 365 * DAY),
      attempts: 1,
      ip: meta.ip,
      userAgent: clip(meta.userAgent),
    },
  });
}

/** `resumed` counts the assessments that were waiting for this proof and are back in the queue. */
export type VerifyResult = { ok: true; proofId: string; resumed: number } | { ok: false; error: CheckError; detail: string };

/** "Check now" for the DNS, file and meta methods. */
export async function verifyPublished(input: { domain: Domain; user: Account; method: LiveMethod; meta: RequestMeta }): Promise<VerifyResult> {
  const { domain, user, method, meta } = input;
  if (!checkHost(domain.hostname, hostPolicy()).ok) return { ok: false, error: "host", detail: "This hostname is no longer accepted." };

  const attempt = await openAttempt(domain, method, publishInfo(domain).value, meta);
  const result = await liveCheck(domain, method, netConfigFromEnv());
  if (!result.ok) {
    await prisma.domainVerification.update({ where: { id: attempt.id }, data: { lastError: `${result.error}: ${result.detail}`.slice(0, 1000) } });
    return { ok: false, error: result.error, detail: result.detail };
  }
  const proof = await completeVerification({
    domain,
    owner: user,
    method,
    evidence: result.evidence,
    meta,
    attempt: { id: attempt.id },
    audit: { actor: customerActor(user.email), action: "domain.verify", ip: meta.ip, userAgent: meta.userAgent },
  });
  if (!proof) return { ok: false, error: "lookup", detail: "The check could not be recorded. Try again." };
  const { resumed } = await afterVerified(domain, proof);
  return { ok: true, proofId: proof.id, resumed: resumed.length };
}

/** The newest attempt per method, for the "last check" line on the page. */
export async function latestAttempts(domainId: string): Promise<Record<string, DomainVerification>> {
  const rows = await prisma.domainVerification.findMany({ where: { domainId }, orderBy: { createdAt: "desc" }, take: 40 });
  const latest: Record<string, DomainVerification> = {};
  for (const row of rows) if (!latest[row.method]) latest[row.method] = row;
  return latest;
}

// ------------------------------------------------------------- role mailbox

function codePepper(): string {
  const pepper = process.env.DELIVERY_CODE_PEPPER || "";
  if (pepper && pepper !== "replace-with-long-random") return pepper;
  if (isLocalDeployment()) return "local-dev-pepper";
  throw new Error("DELIVERY_CODE_PEPPER is not set. Verification codes cannot be issued without it.");
}

export type SendCodeResult =
  | { ok: true; mailbox: string; delivery: "sent" | "pending"; duplicate?: boolean }
  | {
      ok: false;
      error:
        | "host"
        | "mailbox-invalid"
        | "mailbox-role"
        | "mailbox-host"
        | "mailbox-suppressed"
        | "mailbox-provider"
        | "mailbox-paused"
        | "mailbox-off"
        | "send-cap"
        | "host-cap"
        | "private"
        | "lookup"
        | "busy";
    };

// ----- the role mailbox of one host: wrong codes, pauses and the switch (S4)
//
// Several accounts can hold the same hostname, so these rules belong to the hostname, not to one
// account's domain row. Each event is an audit row with the target host:<hostname>, and the state
// is read back from those rows:
//
//   domain.code.wrong       one wrong code, with the account and address that entered it
//   domain.mailbox.pause    a pause: its end (meta.until), its number within 24 hours, its ticket
//   domain.mailbox.unpause  staff ended a pause before its time
//   domain.mailbox.off/on   a verified owner or staff switched mailbox codes off, or on again
//
// Every change goes through withHostLock(), so wrong codes, pauses, switches and code requests of one
// host are handled one at a time, whichever account they come from. There is no automatic switch-off.

const WRONG_ACTION = "domain.code.wrong";
const PAUSE_ACTION = "domain.mailbox.pause";
const UNPAUSE_ACTION = "domain.mailbox.unpause";
const OFF_ACTION = "domain.mailbox.off";
const ON_ACTION = "domain.mailbox.on";

/** The audit actions that make up the history of a host's role mailbox, for the staff record. */
export const MAILBOX_ACTIONS = [WRONG_ACTION, PAUSE_ACTION, UNPAUSE_ACTION, OFF_ACTION, ON_ACTION];

/** The audit target of the role mailbox of a hostname, in every account. */
export function mailboxTarget(hostname: string) {
  return `host:${hostname}`;
}

/** A pause that started this long ago is over, the long one included. */
const PAUSE_LOOKBACK_MS = Math.max(DAY, MAILBOX_LONG_PAUSE_HOURS * HOUR);

export type MailboxPause = { since: Date; until: Date; long: boolean; number: number };
export type MailboxSwitchOff = { since: Date; by: "owner" | "staff"; actor: string; reason: string | null };
export type MailboxState = { paused: MailboxPause | null; off: MailboxSwitchOff | null };

type AuditReader = Pick<Prisma.TransactionClient, "auditLog">;

function pauseOf(row: { createdAt: Date; meta: Prisma.JsonValue | null }): MailboxPause {
  const meta = asRecord(row.meta);
  const minutes = typeof meta.minutes === "number" && meta.minutes > 0 ? meta.minutes : MAILBOX_PAUSE_MINUTES;
  const stated = typeof meta.until === "string" ? new Date(meta.until) : null;
  const until = stated && !Number.isNaN(stated.getTime()) ? stated : new Date(row.createdAt.getTime() + minutes * 60_000);
  return { since: row.createdAt, until, long: meta.long === true, number: typeof meta.pause === "number" ? meta.pause : 1 };
}

function switchOffOf(row: { createdAt: Date; actor: string; meta: Prisma.JsonValue | null }): MailboxSwitchOff {
  const meta = asRecord(row.meta);
  return { since: row.createdAt, by: meta.by === "owner" ? "owner" : "staff", actor: row.actor, reason: typeof meta.reason === "string" ? meta.reason : null };
}

function domainIdIn(meta: Prisma.JsonValue | null): string | null {
  const value = asRecord(meta).domainId;
  return typeof value === "string" && value ? value : null;
}

async function readMailboxState(client: AuditReader, hostname: string, now: Date): Promise<MailboxState> {
  const target = mailboxTarget(hostname);
  // The newest pause or lift decides: a lift ends the pause before it.
  const pauseRow = await client.auditLog.findFirst({
    where: { target, action: { in: [PAUSE_ACTION, UNPAUSE_ACTION] }, createdAt: { gt: new Date(now.getTime() - PAUSE_LOOKBACK_MS) } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { action: true, createdAt: true, meta: true },
  });
  const switchRow = await client.auditLog.findFirst({
    where: { target, action: { in: [OFF_ACTION, ON_ACTION] } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { action: true, actor: true, createdAt: true, meta: true },
  });
  const pause = pauseRow?.action === PAUSE_ACTION ? pauseOf(pauseRow) : null;
  return {
    paused: pause && pause.until.getTime() > now.getTime() ? pause : null,
    off: switchRow?.action === OFF_ACTION ? switchOffOf(switchRow) : null,
  };
}

/** Whether mailbox codes are paused or switched off for a host right now. */
export async function mailboxState(hostname: string, now = new Date()): Promise<MailboxState> {
  return readMailboxState(prisma, hostname, now);
}

/**
 * Run `fn` in a transaction that first locks every domain row of the host. Wrong codes, pauses,
 * switches and code requests of one host then happen one at a time, whichever account they come
 * from, and the counts they read are exact. The rows are locked in index order, so two of these
 * never wait for each other in a circle; the other writers of a domain row (a verification, a
 * removal) only ever hold their own row and never wait for this one while holding it.
 */
async function withHostLock<T>(hostname: string, fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM \`Domain\` WHERE hostname = ${hostname} FOR UPDATE`;
      return fn(tx);
    },
    { isolationLevel: "ReadCommitted", maxWait: 15_000, timeout: 30_000 },
  );
}

/** The owners of a host today: accounts whose own domain row for it is verified and unexpired (S4). */
async function hostOwners(hostname: string, now = new Date()) {
  const rows = await prisma.domain.findMany({ where: { hostname, status: "VERIFIED", expiresAt: { gt: now } }, select: { id: true, userId: true, evidence: true } });
  return rows.filter((row) => !isRemovedDomain(row));
}

type StartedPause = MailboxPause & { first: boolean; wrongTries: number; auditId: string; ticket: { id: string; reference: string } | null };

function utcMoment(date: Date) {
  return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/**
 * The third pause within 24 hours opens a ticket on the abuse desk, inside the transaction that
 * starts the pause. The ticket names the host; the accounts and addresses are on the staff record.
 */
async function openPauseTicket(tx: Prisma.TransactionClient, input: { hostname: string; until: Date; wrongTries: number; now: Date }) {
  const tries = await tx.auditLog.findMany({
    where: { target: mailboxTarget(input.hostname), action: WRONG_ACTION, createdAt: { gt: new Date(input.now.getTime() - DAY) } },
    select: { userId: true, ip: true },
  });
  const accounts = new Set(tries.map((entry) => entry.userId).filter(Boolean)).size;
  const addresses = new Set(tries.map((entry) => entry.ip).filter(Boolean)).size;
  const sender = "hackmywebsite.ai portal (automatic)";
  const notes = [
    `Opened by the portal: mailbox codes for ${input.hostname} were paused for the third time within 24 hours, so this pause lasts 24 hours, until ${utcMoment(input.until)}.`,
    `${input.wrongTries} wrong codes were entered for this host in the last 24 hours, from ${accounts} account${accounts === 1 ? "" : "s"} and ${addresses} address${addresses === 1 ? "" : "es"}. Somebody may be guessing codes for a site that is not theirs.`,
    "Which accounts and addresses: Verifications page, the record of any domain row of this host. There you can lift the pause or switch mailbox codes off for the host, with a reason. The other ways to verify keep working throughout.",
  ].join(" ");
  const ticket = await createTicket(
    { receivedAt: input.now, channel: "other", sender, senderDomain: null, deadlineAt: input.until, target: input.hostname, nature: "other", notes, createdBy: "system" },
    tx,
  );
  await audit({
    tx,
    actor: "system",
    action: "abuse.ticket.create",
    target: `abuse:${ticket.reference}`,
    ip: null,
    userAgent: null,
    meta: { channel: "other", nature: "other", sender, target: input.hostname, deadlineAt: input.until.toISOString(), source: "mailbox-pause" },
  });
  return { id: ticket.id, reference: ticket.reference };
}

/**
 * A wrong code was entered. It is counted for the host, over all codes and accounts, and the count of
 * the last 24 hours decides whether mailbox codes pause (pauseAfterWrongTry). Returns the pause this
 * try started, or null. A try that lands just after another one started a pause is counted and starts
 * nothing more.
 */
async function recordWrongTry(input: { domain: Pick<Domain, "id" | "hostname">; user: Account; meta: RequestMeta }): Promise<StartedPause | null> {
  const { domain, user, meta } = input;
  const target = mailboxTarget(domain.hostname);
  const started = await withHostLock(domain.hostname, async (tx): Promise<StartedPause | null> => {
    const now = new Date();
    const since = new Date(now.getTime() - DAY);
    await audit({
      tx,
      actor: customerActor(user.email),
      action: WRONG_ACTION,
      target,
      userId: user.id,
      ip: meta.ip,
      userAgent: meta.userAgent,
      meta: { hostname: domain.hostname, domainId: domain.id },
    });
    const state = await readMailboxState(tx, domain.hostname, now);
    if (state.paused || state.off) return null;
    const wrongTries = await tx.auditLog.count({ where: { target, action: WRONG_ACTION, createdAt: { gt: since } } });
    const pausesToday = await tx.auditLog.count({ where: { target, action: PAUSE_ACTION, createdAt: { gt: since } } });
    const decision = pauseAfterWrongTry({ wrongTries, pausesToday });
    if (!decision) return null;
    const until = new Date(now.getTime() + decision.minutes * 60_000);
    const ticket = decision.long ? await openPauseTicket(tx, { hostname: domain.hostname, until, wrongTries, now }) : null;
    const row = await audit({
      tx,
      actor: "system",
      action: PAUSE_ACTION,
      target,
      userId: user.id,
      ip: meta.ip,
      userAgent: meta.userAgent,
      meta: {
        hostname: domain.hostname,
        domainId: domain.id,
        minutes: decision.minutes,
        until: until.toISOString(),
        wrongTries,
        pause: decision.number,
        long: decision.long,
        ticket: ticket?.reference ?? null,
      },
    });
    return { since: row.createdAt, until, long: decision.long, number: decision.number, first: decision.first, wrongTries, auditId: row.id, ticket };
  });
  if (started) await announcePause(domain, started);
  return started;
}

/**
 * Who hears of a pause. The first pause within 24 hours tells every owner of the host (portal and
 * mail) and the abuse desk (its alert mail, through the same outbox as the ticket alerts). The third
 * brought a ticket, and a new ticket alerts the desk by itself. Nothing here undoes the pause.
 */
async function announcePause(domain: Pick<Domain, "id" | "hostname">, pause: StartedPause) {
  if (pause.first) {
    let owners: Awaited<ReturnType<typeof hostOwners>> = [];
    try {
      owners = await hostOwners(domain.hostname);
      for (const owner of owners) {
        await tellOwner({
          userId: owner.userId,
          kind: "mailbox_paused",
          title: `Mailbox codes for ${domain.hostname} are paused`,
          body: `${pause.wrongTries} wrong codes were entered for ${domain.hostname} within 24 hours, so mailbox codes for it are paused until ${formatClock(pause.until)}, in every account. Somebody may be guessing codes. You can still verify with a DNS record, a file or a meta tag, and on the Domains page you can switch mailbox codes off for ${domain.hostname} altogether.`,
          href: `/domains?domain=${owner.id}&method=email`,
          email: true,
        });
      }
    } catch (error) {
      console.error("[verification] the owners of a paused host were not told:", error instanceof Error ? error.message : error);
    }
    try {
      const mail = mailboxPauseAlertMail({
        pauseId: pause.auditId,
        recordHref: `/admin/verifications?domain=${domain.id}`,
        until: pause.until,
        wrongTries: pause.wrongTries,
        ownersTold: owners.length,
        now: new Date(),
      });
      const queued = await sendVerificationMail({ kind: "abuse_alert", to: abuseEmail(), ...mail });
      if (queued.status === "suppressed") console.error(`[verification] the abuse desk address ${abuseEmail()} is on the mail suppression list: the pause alert was not sent.`);
    } catch (error) {
      console.error("[verification] the abuse desk was not told of a pause:", error instanceof Error ? error.message : error);
    }
  }
  // Never throws. What cannot be sent now is sent by the abuse job.
  if (pause.ticket) await alertTicketCreated(pause.ticket.id);
}

export type MailboxSwitchResult = { ok: true; changed: boolean } | { ok: false; error: "mailbox-owner" | "mailbox-staff-off" | "reason" };

/** Codes that are open for the host when mailbox codes are switched off end there, in every account. */
async function closeOpenCodes(tx: Prisma.TransactionClient, hostname: string, now: Date): Promise<number> {
  const rows = await tx.domain.findMany({ where: { hostname }, select: { id: true } });
  if (rows.length === 0) return 0;
  const closed = await tx.domainVerification.updateMany({
    where: { domainId: { in: rows.map((row) => row.id) }, method: "email", usedAt: null },
    data: { usedAt: now, lastError: "closed: mailbox codes were switched off for this host" },
  });
  return closed.count;
}

function staffReason(value: unknown) {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, 1000);
}

/**
 * A verified owner switches mailbox codes for its host off, or on again (S4). Off holds for every
 * account that holds the host, and the codes that are open end. An owner cannot switch on what staff
 * switched off. An account without a valid verification of the host is refused: a stranger can at
 * most pause mailbox codes, by guessing.
 */
export async function switchMailboxByOwner(input: { domain: Pick<Domain, "id" | "hostname">; user: Account; on: boolean; meta: RequestMeta }): Promise<MailboxSwitchResult> {
  const { domain, user, on, meta } = input;
  return withHostLock(domain.hostname, async (tx): Promise<MailboxSwitchResult> => {
    const now = new Date();
    const current = await tx.domain.findFirst({ where: { id: domain.id, userId: user.id } });
    if (!current || isRemovedDomain(current) || domainState(current, now) !== "verified") return { ok: false, error: "mailbox-owner" };
    const state = await readMailboxState(tx, domain.hostname, now);
    const target = mailboxTarget(domain.hostname);
    if (!on) {
      if (state.off) return { ok: true, changed: false };
      const closedCodes = await closeOpenCodes(tx, domain.hostname, now);
      await audit({ tx, actor: customerActor(user.email), action: OFF_ACTION, target, userId: user.id, ip: meta.ip, userAgent: meta.userAgent, meta: { hostname: domain.hostname, domainId: domain.id, by: "owner", closedCodes } });
      return { ok: true, changed: true };
    }
    if (!state.off) return { ok: true, changed: false };
    if (state.off.by === "staff") return { ok: false, error: "mailbox-staff-off" };
    await audit({
      tx,
      actor: customerActor(user.email),
      action: ON_ACTION,
      target,
      userId: user.id,
      ip: meta.ip,
      userAgent: meta.userAgent,
      meta: { hostname: domain.hostname, domainId: domain.id, by: "owner", offSince: state.off.since.toISOString() },
    });
    return { ok: true, changed: true };
  });
}

/**
 * Staff switch mailbox codes for a host off, or on again, after a review (S4). A reason is required
 * and kept in the audit trail. A staff switch-off replaces an owner's: then only staff switch on.
 */
export async function switchMailboxByStaff(input: {
  domain: Pick<Domain, "id" | "hostname">;
  staff: { actor: string; userId: string | null };
  on: boolean;
  reason: unknown;
  meta: RequestMeta;
}): Promise<MailboxSwitchResult> {
  const { domain, staff, on, meta } = input;
  const reason = staffReason(input.reason);
  if (reason.length < 5) return { ok: false, error: "reason" };
  return withHostLock(domain.hostname, async (tx): Promise<MailboxSwitchResult> => {
    const now = new Date();
    const state = await readMailboxState(tx, domain.hostname, now);
    const target = mailboxTarget(domain.hostname);
    if (!on) {
      if (state.off?.by === "staff") return { ok: true, changed: false };
      const closedCodes = await closeOpenCodes(tx, domain.hostname, now);
      await audit({
        tx,
        actor: staff.actor,
        action: OFF_ACTION,
        target,
        userId: staff.userId,
        ip: meta.ip,
        userAgent: meta.userAgent,
        meta: { hostname: domain.hostname, domainId: domain.id, by: "staff", reason, closedCodes, replacedOwnerSwitch: state.off?.by === "owner" },
      });
      return { ok: true, changed: true };
    }
    if (!state.off) return { ok: true, changed: false };
    await audit({
      tx,
      actor: staff.actor,
      action: ON_ACTION,
      target,
      userId: staff.userId,
      ip: meta.ip,
      userAgent: meta.userAgent,
      meta: { hostname: domain.hostname, domainId: domain.id, by: "staff", reason, offBy: state.off.by, offSince: state.off.since.toISOString() },
    });
    return { ok: true, changed: true };
  });
}

/**
 * Staff end a pause before its time, with a reason. Wrong codes of the last 24 hours still count,
 * so the next wrong code pauses mailbox codes again.
 */
export async function liftMailboxPause(input: {
  domain: Pick<Domain, "id" | "hostname">;
  staff: { actor: string; userId: string | null };
  reason: unknown;
  meta: RequestMeta;
}): Promise<{ ok: true; changed: boolean } | { ok: false; error: "reason" }> {
  const { domain, staff, meta } = input;
  const reason = staffReason(input.reason);
  if (reason.length < 5) return { ok: false, error: "reason" };
  return withHostLock(domain.hostname, async (tx): Promise<{ ok: true; changed: boolean }> => {
    const state = await readMailboxState(tx, domain.hostname, new Date());
    if (!state.paused) return { ok: true, changed: false };
    await audit({
      tx,
      actor: staff.actor,
      action: UNPAUSE_ACTION,
      target: mailboxTarget(domain.hostname),
      userId: staff.userId,
      ip: meta.ip,
      userAgent: meta.userAgent,
      meta: {
        hostname: domain.hostname,
        domainId: domain.id,
        reason,
        pause: state.paused.number,
        long: state.paused.long,
        pausedSince: state.paused.since.toISOString(),
        pausedUntil: state.paused.until.toISOString(),
      },
    });
    return { ok: true, changed: true };
  });
}

export type MailboxGuard = { hostname: string; domainId: string | null; paused: MailboxPause | null; off: MailboxSwitchOff | null };

/** Every host whose mailbox codes are paused or switched off right now, newest first. For the staff page. */
export async function mailboxGuards(now = new Date()): Promise<MailboxGuard[]> {
  const select = { target: true, action: true, actor: true, createdAt: true, meta: true } as const;
  const order = [{ createdAt: "desc" as const }, { id: "desc" as const }];
  const [pauseRows, switchRows] = await Promise.all([
    prisma.auditLog.findMany({
      where: { action: { in: [PAUSE_ACTION, UNPAUSE_ACTION] }, target: { startsWith: "host:" }, createdAt: { gt: new Date(now.getTime() - PAUSE_LOOKBACK_MS) } },
      orderBy: order,
      take: 2000,
      select,
    }),
    prisma.auditLog.findMany({ where: { action: { in: [OFF_ACTION, ON_ACTION] }, target: { startsWith: "host:" } }, orderBy: order, take: 5000, select }),
  ]);
  // The newest row per host decides, as in readMailboxState.
  const newest = <T extends { target: string | null }>(rows: T[]) => {
    const seen = new Map<string, T>();
    for (const row of rows) if (row.target && !seen.has(row.target)) seen.set(row.target, row);
    return [...seen.values()];
  };
  const guards = new Map<string, MailboxGuard>();
  for (const row of newest(pauseRows)) {
    if (row.action !== PAUSE_ACTION || !row.target) continue;
    const pause = pauseOf(row);
    if (pause.until.getTime() <= now.getTime()) continue;
    const hostname = row.target.slice("host:".length);
    guards.set(hostname, { hostname, domainId: domainIdIn(row.meta), paused: pause, off: null });
  }
  for (const row of newest(switchRows)) {
    if (row.action !== OFF_ACTION || !row.target) continue;
    const hostname = row.target.slice("host:".length);
    const known = guards.get(hostname);
    guards.set(hostname, { hostname, domainId: known?.domainId ?? domainIdIn(row.meta), paused: known?.paused ?? null, off: switchOffOf(row) });
  }
  const since = (guard: MailboxGuard) => Math.max(guard.paused?.since.getTime() ?? 0, guard.off?.since.getTime() ?? 0);
  return [...guards.values()].sort((a, b) => since(b) - since(a)).slice(0, 100);
}

/** Who asked for a code, which decides the quota it counts against (S4). Kept in the code row's evidence. */
type RequestedAs = "owner" | "other";

/**
 * Why no further code may be mailed for this host right now, or null. Counted in the database, so
 * it holds across restarts, instances and accounts. An owner counts only its own requests of the
 * last hour; every other account shares the requests that were not made by an owner.
 */
async function codeRefusal(
  client: Pick<Prisma.TransactionClient, "auditLog" | "domainVerification">,
  domain: Pick<Domain, "id" | "hostname">,
  owner: boolean,
  now: Date,
): Promise<"mailbox-off" | "mailbox-paused" | "send-cap" | "host-cap" | null> {
  const state = await readMailboxState(client, domain.hostname, now);
  if (state.off) return "mailbox-off";
  if (state.paused) return "mailbox-paused";
  const hourAgo = new Date(now.getTime() - HOUR);
  if (owner) {
    const mine = await client.domainVerification.count({ where: { domainId: domain.id, method: "email", createdAt: { gt: hourAgo } } });
    return codeRequestRefusal({ owner: true, mineLastHour: mine, othersLastHour: 0, othersLastDay: 0 });
  }
  const rows = await client.domainVerification.findMany({
    where: { method: "email", createdAt: { gt: new Date(now.getTime() - DAY) }, domain: { hostname: domain.hostname } },
    select: { createdAt: true, evidence: true },
  });
  // A request that an owner made counts for that owner only. Rows without the mark count here.
  const others = rows.filter((row) => asRecord(row.evidence).requestedAs !== "owner");
  return codeRequestRefusal({
    owner: false,
    mineLastHour: 0,
    othersLastHour: others.filter((row) => row.createdAt.getTime() > hourAgo.getTime()).length,
    othersLastDay: others.length,
  });
}

/** The same mailbox asked for again within this time is the same request sent twice, not a new one. */
const DUPLICATE_WINDOW_MS = 20_000;

/** A code that was just mailed to this very mailbox and is still open: the answer to a double submit. */
async function justSent(domainId: string, mailbox: string, now: Date): Promise<"sent" | "pending" | null> {
  const latest = await prisma.domainVerification.findFirst({ where: { domainId, method: "email" }, orderBy: { createdAt: "desc" } });
  if (!latest || latest.usedAt || latest.createdAt.getTime() <= now.getTime() - DUPLICATE_WINDOW_MS) return null;
  const sent = asRecord(latest.evidence);
  if (sent.mailbox !== mailbox) return null;
  return sent.delivery === "pending" ? "pending" : "sent";
}

/**
 * Mail an eight-digit code to one role mailbox at the exact host (D1). The code is never
 * returned, shown or put in a URL (D2): the only way to learn it is to read that mailbox.
 * Nothing is mailed while mailbox codes for the host are paused or switched off, and the
 * quotas of S4 hold: an owner of the host has its own, every other account shares one.
 */
export async function sendEmailCode(input: { domain: Domain; user: Account; email: unknown; meta: RequestMeta }, attempt = 0): Promise<SendCodeResult> {
  const { domain, user, meta } = input;
  if (!checkHost(domain.hostname, hostPolicy()).ok) return { ok: false, error: "host" };
  // At a mail provider a role mailbox can be anybody's, so it proves nothing about the site (D23).
  if (isMailProviderDomain(domain.hostname)) return { ok: false, error: "mailbox-provider" };
  const parsed = parseRoleMailbox(input.email, domain.hostname);
  if (!parsed.ok) return { ok: false, error: parsed.reason === "role" ? "mailbox-role" : parsed.reason === "host" ? "mailbox-host" : "mailbox-invalid" };
  const pepper = codePepper();
  const now = new Date();

  // A double click or a resubmitted form must not mail twice, and must not replace the code that is on its way.
  const repeated = await justSent(domain.id, parsed.mailbox, now);
  if (repeated) return { ok: true, mailbox: parsed.mailbox, delivery: repeated, duplicate: true };

  // The owner of the host is an account whose own row for it holds a valid verification.
  const owner = domainState(domain, now) === "verified";
  // A first look, before the DNS lookup. The count that decides is taken again under the host lock.
  const refused = await codeRefusal(prisma, domain, owner, now);
  if (refused) return { ok: false, error: refused };

  const resolved = await hostAddresses(domain.hostname, netConfigFromEnv());
  if (!resolved.ok) return { ok: false, error: resolved.error === "private" ? "private" : "lookup" };

  const code = generateCode();
  const requester = accountEmail(user);
  const requestedAs: RequestedAs = owner ? "owner" : "other";
  const evidence = { mailbox: parsed.mailbox, requestedBy: requester, requestedAs, addresses: resolved.addresses };
  const created = await withHostLock(domain.hostname, async (tx) => {
    // Two submits in the same instant both got this far with the same copy of the domain row. This
    // conditional write lets one of them through. The other waits until the first has committed its
    // code, then matches nothing and leaves without a code and without a mail.
    const claimed = await tx.domain.updateMany({ where: { id: domain.id, updatedAt: domain.updatedAt }, data: { method: domain.method } });
    if (claimed.count === 0) return { row: null, refused: null };
    // Requests for this host now wait for each other, so this count is exact, across accounts.
    const late = await codeRefusal(tx, domain, owner, new Date());
    if (late) return { row: null, refused: late };
    // Only the newest code counts.
    await tx.domainVerification.updateMany({
      where: { domainId: domain.id, method: "email", usedAt: null },
      data: { usedAt: now, lastError: "superseded by a newer code" },
    });
    const row = await tx.domainVerification.create({
      data: {
        domainId: domain.id,
        method: "email",
        tokenHash: hashCode(code, domain.id, pepper),
        expiresAt: new Date(now.getTime() + CODE_TTL_MINUTES * 60_000),
        ip: meta.ip,
        userAgent: clip(meta.userAgent),
        evidence,
      },
    });
    return { row, refused: null };
  });
  if (created.refused) return { ok: false, error: created.refused };
  const row = created.row;
  if (!row) {
    const raced = await justSent(domain.id, parsed.mailbox, new Date());
    if (raced) return { ok: true, mailbox: parsed.mailbox, delivery: raced, duplicate: true };
    // The row changed for another reason, such as a check from another tab. Once more, with the row as it is now.
    const fresh = attempt < 2 ? await prisma.domain.findUnique({ where: { id: domain.id } }) : null;
    return fresh ? sendEmailCode({ ...input, domain: fresh }, attempt + 1) : { ok: false, error: "busy" };
  }

  const mail = await sendVerificationMail({
    kind: "domain_verification",
    to: parsed.mailbox,
    userId: user.id,
    subject: `Verification code for ${domain.hostname}`,
    title: `Someone asked to verify ${domain.hostname}`,
    paragraphs: [
      `${requester} asked hackmywebsite.ai to verify control of ${domain.hostname}. This message went to ${parsed.mailbox} because it is a role mailbox of that domain.`,
      `The code expires in ${CODE_TTL_MINUTES} minutes.`,
      `Entering this code in the hackmywebsite.ai portal confirms that ${requester} may order active security testing of ${domain.hostname}. Such tests include real attack attempts against the site.`,
      `Do not share this code. Give it to ${requester} only if that person may authorize security testing of ${domain.hostname} for your organisation.`,
      `If you did not expect this message, do nothing. Without the code nothing is tested. You can report it to ${abuseEmail()}.`,
    ],
    code: { label: "Verification code", value: code },
    // Never delivered after the code is dead, and a mail for this domain that has not left yet is replaced by this one.
    expiresAt: row.expiresAt,
    dedupeKey: `domain-code:${domain.id}`,
  });

  if (mail.status === "suppressed") {
    // We do not mail this mailbox (it bounced or complained before). No mail left, so the code is of no use.
    await prisma.domainVerification.update({
      where: { id: row.id },
      data: { usedAt: new Date(), lastError: "not mailed: the mailbox is suppressed", evidence: { ...evidence, outboxId: mail.id, delivery: mail.status } },
    });
    return { ok: false, error: "mailbox-suppressed" };
  }
  await prisma.domainVerification.update({
    where: { id: row.id },
    data: { evidence: { ...evidence, outboxId: mail.id, delivery: mail.status } },
  });
  await audit({
    actor: customerActor(user.email),
    action: "domain.code.send",
    target: `domain:${domain.id}`,
    userId: user.id,
    ip: meta.ip,
    userAgent: meta.userAgent,
    meta: { hostname: domain.hostname, mailbox: parsed.mailbox, delivery: mail.status },
  });
  return { ok: true, mailbox: parsed.mailbox, delivery: mail.status === "sent" ? "sent" : "pending" };
}

export type ConfirmCodeResult =
  | { ok: true; proofId: string; resumed: number }
  | {
      ok: false;
      error:
        | "code-format"
        | "no-code"
        | "code-expired"
        | "code-locked"
        | "code-wrong"
        | "code-wrong-paused"
        | "code-paused"
        | "code-off"
        | "host"
        | "mailbox-provider"
        | "private"
        | "lookup";
      attemptsLeft?: number;
    };

/**
 * Check a code against the newest unused one. Five wrong tries lock it, counted in the database.
 * Every wrong try also counts for the host, over all codes and accounts: the tenth within 24 hours
 * pauses mailbox codes for the host ("code-wrong-paused"), and so does every further one while
 * the count stays at ten or more (S4).
 */
export async function confirmEmailCode(input: { domain: Domain; user: Account; code: unknown; meta: RequestMeta }): Promise<ConfirmCodeResult> {
  const { domain, user, meta } = input;
  const code = normalizeCode(input.code);
  if (!code) return { ok: false, error: "code-format" };
  if (!checkHost(domain.hostname, hostPolicy()).ok) return { ok: false, error: "host" };
  if (isMailProviderDomain(domain.hostname)) return { ok: false, error: "mailbox-provider" };

  const now = new Date();
  // While mailbox codes for this host are paused or switched off, no code counts: not this account's
  // and not one that another account still has open. Nothing is spent on the code.
  const state = await mailboxState(domain.hostname, now);
  if (state.off) return { ok: false, error: "code-off" };
  if (state.paused) return { ok: false, error: "code-paused" };

  const row = await prisma.domainVerification.findFirst({ where: { domainId: domain.id, method: "email", usedAt: null }, orderBy: { createdAt: "desc" } });
  if (!row) return { ok: false, error: "no-code" };
  if (row.expiresAt <= now) {
    await prisma.domainVerification.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: now, lastError: "expired unused" } });
    return { ok: false, error: "code-expired" };
  }

  // The host must not point at a private or reserved address at the moment it is verified (D5).
  // Checked before the try is counted: a lookup that fails right now costs the customer nothing.
  const reachable = await publicAddressCheck(domain.hostname);
  if (!reachable.ok) return { ok: false, error: reachable.error };

  // Count the try before looking at the code. The where clause is the cap: a sixth try never reaches the comparison.
  const counted = await prisma.domainVerification.updateMany({
    where: { id: row.id, usedAt: null, attempts: { lt: CODE_MAX_ATTEMPTS } },
    data: { attempts: { increment: 1 } },
  });
  if (counted.count === 0) return { ok: false, error: "code-locked" };

  if (!safeEqual(row.tokenHash, hashCode(code, domain.id, codePepper()))) {
    const fresh = await prisma.domainVerification.findUnique({ where: { id: row.id }, select: { attempts: true } });
    const attempts = fresh?.attempts ?? CODE_MAX_ATTEMPTS;
    const lockedNow = attempts >= CODE_MAX_ATTEMPTS;
    if (lockedNow) {
      const locked = await prisma.domainVerification.updateMany({
        where: { id: row.id, usedAt: null },
        data: { usedAt: now, lastError: `locked after ${CODE_MAX_ATTEMPTS} wrong codes` },
      });
      if (locked.count > 0) {
        await audit({
          actor: customerActor(user.email),
          action: "domain.code.locked",
          target: `domain:${domain.id}`,
          userId: user.id,
          ip: meta.ip,
          userAgent: meta.userAgent,
          meta: { hostname: domain.hostname, mailbox: asRecord(row.evidence).mailbox ?? null },
        });
      }
    } else {
      await prisma.domainVerification.updateMany({ where: { id: row.id, usedAt: null }, data: { lastError: "wrong code" } });
    }
    // The try also counts for the host, whichever code and account it came from.
    const pause = await recordWrongTry({ domain, user, meta });
    if (pause) return { ok: false, error: "code-wrong-paused" };
    if (lockedNow) return { ok: false, error: "code-locked" };
    return { ok: false, error: "code-wrong", attemptsLeft: CODE_MAX_ATTEMPTS - attempts };
  }

  const sent = asRecord(row.evidence);
  const proof = await completeVerification({
    domain,
    owner: user,
    method: "email",
    evidence: {
      mailbox: sent.mailbox ?? null,
      outboxId: sent.outboxId ?? null,
      codeSentAt: row.createdAt.toISOString(),
      codeConfirmedAt: now.toISOString(),
      codeRequestedFrom: { ip: row.ip, userAgent: row.userAgent },
      // Whether the account already owned the host when it asked: the code row keeps counting against that quota.
      requestedAs: sent.requestedAs === "owner" || sent.requestedAs === "other" ? sent.requestedAs : null,
      addresses: sent.addresses ?? null,
    },
    meta,
    attempt: { id: row.id, exclusive: true },
    audit: { actor: customerActor(user.email), action: "domain.verify", ip: meta.ip, userAgent: meta.userAgent, meta: { mailbox: sent.mailbox ?? null } },
  });
  // Two correct submits at once: one of them used the code, the other finds it used.
  if (!proof) return { ok: false, error: "no-code" };
  const { resumed } = await afterVerified(domain, proof);
  return { ok: true, proofId: proof.id, resumed: resumed.length };
}

// ----------------------------------------------------------- local shortcut

/** Local development only: verify without proof. Dead on a real host (devFlag). */
export async function devVerify(input: { domain: Domain; user: Account; meta: RequestMeta }): Promise<{ ok: true; proofId: string; resumed: number } | { ok: false }> {
  if (!devFlag("ALLOW_DEV_VERIFICATION")) return { ok: false };
  const proof = await completeVerification({
    domain: input.domain,
    owner: input.user,
    method: "dev",
    evidence: { mode: "local-dev", note: "No proof was checked." },
    meta: input.meta,
    audit: { actor: customerActor(input.user.email), action: "domain.verify", ip: input.meta.ip, userAgent: input.meta.userAgent },
  });
  if (!proof) return { ok: false };
  const { resumed } = await afterVerified(input.domain, proof);
  return { ok: true, proofId: proof.id, resumed: resumed.length };
}

// --------------------------------------------------------- run-start re-check

export type RecheckResult =
  | { ok: true; proofId: string | null; live: boolean; checkedAt: string }
  | { ok: false; transient: false; reason: "not-verified" | "expired" | "revoked" | "proof-missing" | "private-address"; detail: string }
  | { ok: false; transient: true; reason: "lookup-failed"; detail: string };

/**
 * Is this domain still proven, right now (D4)?
 *
 * For every method the host and its www form are resolved: a host that points at a
 * private, loopback, link-local or otherwise reserved address is never a target (D5),
 * whatever the proof says ("private-address"). A host without any address passes this
 * step: there is nothing to reach.
 *
 * DNS, file and meta proofs are then looked up again on the internet: the customer must
 * keep the record, file or tag in place. Role-mailbox and signed-authorization proofs
 * have nothing more to look up, so status and expiry decide (live: false).
 *
 * transient: true means we could not look (leave the run queued and try later).
 * transient: false means the proof is gone (park the run and tell the customer).
 * Read-only: it changes nothing.
 */
export async function recheckOwnership(domainId: string): Promise<RecheckResult> {
  const now = new Date();
  const domain = await prisma.domain.findUnique({ where: { id: domainId } });
  if (!domain) return { ok: false, transient: false, reason: "not-verified", detail: "The domain does not exist." };

  const state = domainState(domain, now);
  if (state === "revoked") return { ok: false, transient: false, reason: "revoked", detail: `The verification of ${domain.hostname} was revoked.` };
  if (state === "pending") return { ok: false, transient: false, reason: "not-verified", detail: `${domain.hostname} has not been verified.` };
  if (state === "expired") {
    const when = domain.expiresAt ? ` on ${formatDay(domain.expiresAt)}` : "";
    return { ok: false, transient: false, reason: "expired", detail: `The verification of ${domain.hostname} expired${when}.` };
  }

  const proof = await currentOwnershipProof(domain.id);
  const method = proof?.method ?? domain.verifiedMethod;
  if (!isLiveMethod(method)) {
    const reachable = await publicAddressCheck(domain.hostname);
    if (reachable.ok) return { ok: true, proofId: proof?.id ?? null, live: false, checkedAt: new Date().toISOString() };
    if (reachable.transient) return { ok: false, transient: true, reason: "lookup-failed", detail: reachable.detail };
    return { ok: false, transient: false, reason: "private-address", detail: reachable.detail };
  }

  const result = await liveCheck(domain, method, netConfigFromEnv());
  if (result.ok) return { ok: true, proofId: proof?.id ?? null, live: true, checkedAt: new Date().toISOString() };
  if (result.transient) return { ok: false, transient: true, reason: "lookup-failed", detail: result.detail };
  if (result.error === "private") return { ok: false, transient: false, reason: "private-address", detail: result.detail };
  return { ok: false, transient: false, reason: "proof-missing", detail: result.detail };
}

// -------------------------------------------------------------- revocation

export type RevokeResult = { ok: true; proofIds: string[]; cancelled: string[] } | { ok: false; error: "missing" | "not-verified" | "reason" };

/**
 * Staff withdraw a verification. The proof is marked revoked (never deleted), the
 * publish value changes, so a record that is still in place no longer verifies, and
 * open runs for the domain end at no charge (D6).
 * The customer can verify again from the same page (D3).
 */
export async function revokeDomain(input: { domainId: string; actor: string; reason: string; meta: RequestMeta }): Promise<RevokeResult> {
  const reason = input.reason.replace(/\s+/g, " ").trim().slice(0, 1000);
  if (reason.length < 5) return { ok: false, error: "reason" };
  const domain = await prisma.domain.findUnique({ where: { id: input.domainId }, include: { user: { select: { id: true, email: true } } } });
  if (!domain) return { ok: false, error: "missing" };

  const now = new Date();
  const withdrawn = { ...asRecord(domain.evidence), revokedAt: now.toISOString(), revokedBy: input.actor, revokedReason: reason };
  const proofIds = await prisma.$transaction(async (tx) => {
    const claimed = await tx.domain.updateMany({
      where: { id: domain.id, status: "VERIFIED" },
      data: {
        status: "REVOKED",
        verificationVersion: { increment: 1 },
        evidence: withdrawn as Prisma.InputJsonValue,
      },
    });
    if (claimed.count === 0) return null;
    const proofs = await tx.ownershipProof.findMany({ where: { domainId: domain.id, revokedAt: null, validUntil: { gt: now } }, select: { id: true } });
    const ids = proofs.map((proof) => proof.id);
    if (ids.length) {
      await tx.ownershipProof.updateMany({ where: { id: { in: ids } }, data: { revokedAt: now, revokedBy: input.actor, revokedReason: reason } });
    }
    await audit({
      tx,
      actor: input.actor,
      action: "domain.revoke",
      target: `domain:${domain.id}`,
      userId: domain.userId,
      ip: input.meta.ip,
      userAgent: input.meta.userAgent,
      meta: { hostname: domain.hostname, reason, proofIds: ids },
    });
    return ids;
  });
  if (!proofIds) return { ok: false, error: "not-verified" };

  const cancelled = await cancelOpenRuns({
    domainId: domain.id,
    reason: `The ownership proof for ${domain.hostname} was withdrawn by staff: ${reason}`,
    actor: input.actor,
  });
  if (cancelled.length) {
    // Kept with the domain, so the page can still say it when the customer looks later.
    await prisma.domain
      .updateMany({ where: { id: domain.id, status: "REVOKED" }, data: { evidence: { ...withdrawn, cancelledRuns: cancelled } as Prisma.InputJsonValue } })
      .catch((error: unknown) => console.error("[verification] cancelled runs were not recorded:", error instanceof Error ? error.message : error));
  }

  // A run that was waiting has ended and its hold is back. A run that a worker was busy with
  // has a stop order and ends when the worker confirms it, so the mail does not say more than that.
  const stopping = cancelled.length
    ? await prisma.run.count({ where: { id: { in: cancelled }, status: { in: ["RUNNING", "REPORTING"] } } }).catch(() => cancelled.length)
    : 0;
  const ended = cancelled.length - stopping;
  const runs =
    (ended
      ? ` ${countAssessments(ended)} for this domain ${ended === 1 ? "was" : "were"} cancelled. Nothing was charged for ${ended === 1 ? "it" : "them"}, and what was held for ${ended === 1 ? "it" : "them"} is back on your balance.`
      : "") +
    (stopping
      ? ` ${countAssessments(stopping)} that ${stopping === 1 ? "was" : "were"} running ${stopping === 1 ? "is" : "are"} being stopped. Nothing is charged for ${stopping === 1 ? "it" : "them"}, and what is held for ${stopping === 1 ? "it" : "them"} returns to your balance when ${stopping === 1 ? "it has" : "they have"} stopped.`
      : "");
  await tellOwner({
    userId: domain.userId,
    kind: "verification_revoked",
    title: `Verification of ${domain.hostname} was withdrawn`,
    body: `Our staff withdrew the verification of ${domain.hostname}. Reason: ${reason}${/[.!?]$/.test(reason) ? "" : "."}${runs} New assessments for this domain cannot start until it is verified again. You can do that from the Domains page. The value to publish for a DNS record, a file or a meta tag has changed: the page shows the new one.`,
    href: `/domains?domain=${domain.id}`,
    email: true,
  });
  return { ok: true, proofIds, cancelled };
}

// --------------------------------------------------------------------- jobs

/**
 * Scheduler job "verification" (D3): mark lapsed verifications EXPIRED and tell the
 * customer, and remind once, seven days before a verification lapses.
 * Safe to run twice at once: every row is claimed with a conditional update first.
 */
export async function runVerificationJobs(): Promise<{ expired: number; reminded: number }> {
  const now = new Date();
  let expired = 0;
  let reminded = 0;

  const lapsed = await prisma.domain.findMany({
    where: { status: "VERIFIED", OR: [{ expiresAt: { lte: now } }, { expiresAt: null }] },
    orderBy: { expiresAt: "asc" },
    take: 200,
  });
  for (const domain of lapsed) {
    const claimed = await prisma.domain.updateMany({
      where: { id: domain.id, status: "VERIFIED", OR: [{ expiresAt: { lte: now } }, { expiresAt: null }] },
      data: { status: "EXPIRED" },
    });
    if (claimed.count === 0) continue;
    expired += 1;
    await audit({
      actor: "system",
      action: "domain.expire",
      target: `domain:${domain.id}`,
      userId: domain.userId,
      ip: null,
      userAgent: null,
      meta: { hostname: domain.hostname, expiredAt: domain.expiresAt?.toISOString() ?? null },
    });
    // Assessments that are already queued for this domain make this a "verification needed" notice.
    const waiting = await prisma.run.count({ where: { domainId: domain.id, status: { in: ["QUEUED", "PENDING_VERIFICATION"] } } });
    const queued = waiting
      ? ` You have ${countAssessments(waiting)} queued for this domain. ${waiting === 1 ? "It starts" : "They start"} only after you verify the domain again.`
      : "";
    await tellOwner({
      userId: domain.userId,
      kind: "verification_expired",
      title: `Verification of ${domain.hostname} has expired`,
      body: `The verification of ${domain.hostname} has expired: a verification is valid for 90 days. New assessments for this domain cannot start until you verify it again.${queued} If your DNS record, file or meta tag is still in place, one press on Check now is enough.`,
      href: `/domains?domain=${domain.id}`,
      email: true,
    });
  }

  const soon = new Date(now.getTime() + EXPIRY_REMINDER_DAYS * DAY);
  const expiring = await prisma.domain.findMany({
    where: { status: "VERIFIED", expiresAt: { gt: now, lte: soon } },
    orderBy: { expiresAt: "asc" },
    take: 200,
  });
  for (const domain of expiring) {
    if (!domain.expiresAt) continue;
    const marker = domain.expiresAt.toISOString();
    const evidence = asRecord(domain.evidence);
    if (evidence.expiryReminderFor === marker) continue;
    // updatedAt in the where clause makes this a claim: a second runner sees a changed row and skips it.
    const claimed = await prisma.domain.updateMany({
      where: { id: domain.id, status: "VERIFIED", updatedAt: domain.updatedAt },
      data: { evidence: { ...evidence, expiryReminderFor: marker } as Prisma.InputJsonValue },
    });
    if (claimed.count === 0) continue;
    reminded += 1;
    const days = Math.max(1, Math.ceil((domain.expiresAt.getTime() - now.getTime()) / DAY));
    await tellOwner({
      userId: domain.userId,
      kind: "verification_expiring",
      title: `Verification of ${domain.hostname} expires in ${days} day${days === 1 ? "" : "s"}`,
      body: `The verification of ${domain.hostname} is valid until ${formatDay(domain.expiresAt)}. After that date new assessments for this domain cannot start until you verify it again. You can do that today: it adds a fresh 90 days. If your DNS record, file or meta tag is still in place, one press on Check now is enough.`,
      href: `/domains?domain=${domain.id}`,
      email: true,
    });
  }

  return { expired, reminded };
}
