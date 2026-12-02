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
import { abuseEmail } from "@/lib/abuse-contact";
import { audit, customerActor } from "@/lib/audit";
import { prisma } from "@/lib/db";
import { devFlag, isLocalDeployment } from "@/lib/dev-flags";
import { notify } from "@/lib/notifications";
import type { RequestMeta } from "@/lib/request-meta";
import {
  CODE_MAX_ATTEMPTS,
  CODE_SENDS_PER_HOST_PER_DAY,
  CODE_SENDS_PER_HOUR,
  CODE_TTL_MINUTES,
  EXPIRY_REMINDER_DAYS,
  FILE_MAX_BYTES,
  MAILBOX_LOCKOUT_CODES,
  MAILBOX_LOCKOUT_DAYS,
  META_NAME,
  PAGE_MAX_BYTES,
  WELL_KNOWN_PATH,
  checkHost,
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
        | "mailbox-locked"
        | "send-cap"
        | "host-cap"
        | "private"
        | "lookup"
        | "busy";
    };

// ----- three locked codes in a row switch the role mailbox off for a host (D23)

const LOCKOUT_ACTION = "domain.mailbox.lockout";

/** Every row of one hostname, in any account: the code limits and the lock-out are counted per host. */
async function rowsOfHost(hostname: string): Promise<{ ids: string[]; targets: string[] }> {
  const rows = await prisma.domain.findMany({ where: { hostname }, select: { id: true } });
  return { ids: rows.map((row) => row.id), targets: rows.map((row) => `domain:${row.id}`) };
}

export type MailboxLockout = { since: Date; until: Date };

/** The lock-out that is in force for a host today, or null. Its record is the audit row that started it. */
export async function mailboxLockout(hostname: string, now = new Date()): Promise<MailboxLockout | null> {
  const { targets } = await rowsOfHost(hostname);
  if (targets.length === 0) return null;
  const row = await prisma.auditLog.findFirst({
    where: { action: LOCKOUT_ACTION, target: { in: targets }, createdAt: { gt: new Date(now.getTime() - MAILBOX_LOCKOUT_DAYS * DAY) } },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  return row ? { since: row.createdAt, until: new Date(row.createdAt.getTime() + MAILBOX_LOCKOUT_DAYS * DAY) } : null;
}

/** Every lock-out that is in force today, newest first. For the staff page. */
export async function activeMailboxLockouts(now = new Date()) {
  const rows = await prisma.auditLog.findMany({
    where: { action: LOCKOUT_ACTION, createdAt: { gt: new Date(now.getTime() - MAILBOX_LOCKOUT_DAYS * DAY) } },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  return rows.map((row) => {
    const meta = asRecord(row.meta);
    return {
      id: row.id,
      hostname: typeof meta.hostname === "string" ? meta.hostname : "unknown host",
      account: typeof meta.account === "string" ? meta.account : null,
      address: row.ip,
      domainId: row.target?.startsWith("domain:") ? row.target.slice(7) : null,
      since: row.createdAt,
      until: new Date(row.createdAt.getTime() + MAILBOX_LOCKOUT_DAYS * DAY),
    };
  });
}

/**
 * A code was just locked by wrong tries. Three locked codes in a row for one host switch
 * the role mailbox off for that host for seven days: guessing must not become a matter of
 * patience. "In a row" is counted over all accounts, since the last code that was entered
 * correctly and since the last lock-out. Returns true when this lock started a lock-out.
 */
async function noteLockedCode(domain: Pick<Domain, "id" | "hostname">, user: Account, meta: RequestMeta): Promise<boolean> {
  const { ids, targets } = await rowsOfHost(domain.hostname);
  const [lastLockout, lastSuccess] = await Promise.all([
    prisma.auditLog.findFirst({ where: { action: LOCKOUT_ACTION, target: { in: targets } }, orderBy: { createdAt: "desc" }, select: { createdAt: true } }),
    prisma.domainVerification.findFirst({
      where: { domainId: { in: ids }, method: "email", verifiedAt: { not: null } },
      orderBy: { verifiedAt: "desc" },
      select: { verifiedAt: true },
    }),
  ]);
  const since = new Date(Math.max(lastLockout?.createdAt.getTime() ?? 0, lastSuccess?.verifiedAt?.getTime() ?? 0));
  const locked = await prisma.domainVerification.count({
    where: { domainId: { in: ids }, method: "email", usedAt: { gt: since }, lastError: { startsWith: "locked after" } },
  });
  if (locked < MAILBOX_LOCKOUT_CODES) return false;
  const until = new Date(Date.now() + MAILBOX_LOCKOUT_DAYS * DAY);
  await audit({
    actor: "system",
    action: LOCKOUT_ACTION,
    target: `domain:${domain.id}`,
    userId: user.id,
    ip: meta.ip,
    userAgent: meta.userAgent,
    meta: { hostname: domain.hostname, lockedCodes: locked, days: MAILBOX_LOCKOUT_DAYS, until: until.toISOString(), account: accountEmail(user) },
  });
  return true;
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
 * Mail a six-digit code to one role mailbox at the exact host (D1). The code is never
 * returned, shown or put in a URL (D2): the only way to learn it is to read that mailbox.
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

  // After three locked codes in a row nobody gets a code for this host for seven days.
  if (await mailboxLockout(domain.hostname, now)) return { ok: false, error: "mailbox-locked" };

  // Send caps are counted in the database, so they hold across restarts, instances and accounts.
  const [mine, everyone] = await Promise.all([
    prisma.domainVerification.count({ where: { domainId: domain.id, method: "email", createdAt: { gt: new Date(now.getTime() - HOUR) } } }),
    prisma.domainVerification.count({ where: { method: "email", createdAt: { gt: new Date(now.getTime() - DAY) }, domain: { hostname: domain.hostname } } }),
  ]);
  if (mine >= CODE_SENDS_PER_HOUR) return { ok: false, error: "send-cap" };
  if (everyone >= CODE_SENDS_PER_HOST_PER_DAY) return { ok: false, error: "host-cap" };

  const resolved = await hostAddresses(domain.hostname, netConfigFromEnv());
  if (!resolved.ok) return { ok: false, error: resolved.error === "private" ? "private" : "lookup" };

  const code = generateCode();
  const requester = accountEmail(user);
  const evidence = { mailbox: parsed.mailbox, requestedBy: requester, addresses: resolved.addresses };
  const row = await prisma.$transaction(async (tx) => {
    // Two submits in the same instant both got this far with the same copy of the domain row. This
    // conditional write lets one of them through. The other waits on the row until the first has
    // committed its code, then matches nothing and leaves without a code and without a mail.
    const claimed = await tx.domain.updateMany({ where: { id: domain.id, updatedAt: domain.updatedAt }, data: { method: domain.method } });
    if (claimed.count === 0) return null;
    // Only the newest code counts.
    await tx.domainVerification.updateMany({
      where: { domainId: domain.id, method: "email", usedAt: null },
      data: { usedAt: now, lastError: "superseded by a newer code" },
    });
    return tx.domainVerification.create({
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
  });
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
      error: "code-format" | "no-code" | "code-expired" | "code-locked" | "code-wrong" | "host" | "mailbox-provider" | "code-host-locked" | "private" | "lookup";
      attemptsLeft?: number;
    };

/** Check a code against the newest unused one. Five wrong tries lock it, counted in the database. */
export async function confirmEmailCode(input: { domain: Domain; user: Account; code: unknown; meta: RequestMeta }): Promise<ConfirmCodeResult> {
  const { domain, user, meta } = input;
  const code = normalizeCode(input.code);
  if (!code) return { ok: false, error: "code-format" };
  if (!checkHost(domain.hostname, hostPolicy()).ok) return { ok: false, error: "host" };
  if (isMailProviderDomain(domain.hostname)) return { ok: false, error: "mailbox-provider" };

  const now = new Date();
  const row = await prisma.domainVerification.findFirst({ where: { domainId: domain.id, method: "email", usedAt: null }, orderBy: { createdAt: "desc" } });
  if (!row) return { ok: false, error: "no-code" };
  if (row.expiresAt <= now) {
    await prisma.domainVerification.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: now, lastError: "expired unused" } });
    return { ok: false, error: "code-expired" };
  }

  // While the role mailbox is switched off for this host, no code counts: not this account's and
  // not one that another account still had open. Nothing is spent on the code.
  if (await mailboxLockout(domain.hostname, now)) return { ok: false, error: "code-host-locked" };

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
    if (attempts >= CODE_MAX_ATTEMPTS) {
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
        await noteLockedCode(domain, user, meta);
      }
      return { ok: false, error: "code-locked" };
    }
    await prisma.domainVerification.updateMany({ where: { id: row.id, usedAt: null }, data: { lastError: "wrong code" } });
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
      ? ` ${countAssessments(ended)} for this domain ${ended === 1 ? "was" : "were"} cancelled. Nothing was charged for ${ended === 1 ? "it" : "them"} and the held budget is back on your balance.`
      : "") +
    (stopping
      ? ` ${countAssessments(stopping)} that ${stopping === 1 ? "was" : "were"} running ${stopping === 1 ? "is" : "are"} being stopped. Nothing is charged for ${stopping === 1 ? "it" : "them"}, and the held budget returns to your balance when ${stopping === 1 ? "it has" : "they have"} stopped.`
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
