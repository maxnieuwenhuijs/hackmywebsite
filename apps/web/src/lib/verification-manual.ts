// Signed authorization (D6): for hosts where DNS, a file and a role mailbox are not
// possible. The customer uploads a signed document, staff confirm the signer through
// a separate channel and approve or reject. An approval is a normal ownership proof.
//
// A request is one DomainVerification row with method "manual":
//   open      usedAt null
//   approved  usedAt and verifiedAt set
//   rejected  usedAt set, lastError "rejected: <note>"
// The uploaded file lives outside the web root in AUTHORIZATION_STORAGE_DIR.

import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { Domain, DomainVerification, Prisma } from "@prisma/client";
import { audit, customerActor } from "@/lib/audit";
import type { AuthorizationRecord } from "@/lib/authorization-letter";
import { prisma } from "@/lib/db";
import type { RequestMeta } from "@/lib/request-meta";
import { afterVerified, completeVerification, hostPolicy, publicAddressCheck, publishInfo, tellDomainOwner, type Account } from "@/lib/verification";
import {
  MAX_DOCUMENT_BYTES,
  REJECTION_CHANNELS,
  REVIEW_CHANNELS,
  STATEMENT_VERSION,
  checkHost,
  cleanFileName,
  detectDocumentType,
  isRejectionChannel,
  isReviewChannel,
  parseSignerFields,
  sha256Hex,
  statementVersionOf,
  type SignerField,
  type SignerFields,
} from "@/lib/verification-core";
import { sendVerificationMail, staffAddresses } from "@/lib/verification-mail";

const DAY = 24 * 60 * 60 * 1000;
const REQUESTS_PER_DOMAIN_PER_DAY = 3;
const STORED_NAME = /^auth_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|png|jpg)$/;

export function authorizationStorageRoot() {
  return path.resolve(process.cwd(), process.env.AUTHORIZATION_STORAGE_DIR || path.join("data", "authorizations"));
}

export type ManualEvidence = {
  signer: SignerFields;
  document: { fileName: string; storedAs: string; sha256: string; bytes: number; contentType: string };
  reference: string;
  accountEmail: string;
  submittedAt: string;
  /** The version of the statement that was current when the document was uploaded. Absent on requests from before versions existed: those are version 1. */
  statementVersion?: string;
  review?: { decision: "approved" | "rejected"; by: string; at: string; channel?: string; note: string };
};

/** The statement version a request was signed under. Its validity is counted the way that version says. */
export function requestStatementVersion(evidence: Pick<ManualEvidence, "statementVersion"> | null): string {
  return statementVersionOf(evidence?.statementVersion);
}

function asEvidence(value: unknown): ManualEvidence | null {
  const record = value && typeof value === "object" && !Array.isArray(value) ? (value as Partial<ManualEvidence>) : null;
  return record?.signer && record.document ? (record as ManualEvidence) : null;
}

export function manualEvidence(row: Pick<DomainVerification, "evidence">): ManualEvidence | null {
  return asEvidence(row.evidence);
}

export function manualState(row: Pick<DomainVerification, "usedAt" | "verifiedAt">): "open" | "approved" | "rejected" {
  if (!row.usedAt) return "open";
  return row.verifiedAt ? "approved" : "rejected";
}

/** The newest signed-authorization request of a domain, whatever its state. */
export async function latestManualRequest(domainId: string) {
  return prisma.domainVerification.findFirst({ where: { domainId, method: "manual" }, orderBy: { createdAt: "desc" } });
}

/**
 * What we hold on the newest signed-authorization request of a domain, for the account it belongs to
 * (the record a customer downloads, src/lib/authorization-letter.ts). It carries the customer's own
 * upload and the outcome of the check, never who of our staff decided, from where, or their note.
 * Null when the domain has no request.
 */
export async function latestManualRecord(domain: Pick<Domain, "id" | "hostname">, account: { email: string | null }, now = new Date()): Promise<AuthorizationRecord | null> {
  const row = await latestManualRequest(domain.id);
  const evidence = row ? asEvidence(row.evidence) : null;
  if (!row || !evidence) return null;

  const state = manualState(row);
  // An approval became an ownership proof: that row says until when it counts and whether it was ended early.
  const proofs = state === "approved" ? await prisma.ownershipProof.findMany({ where: { domainId: domain.id, method: "manual" }, orderBy: { verifiedAt: "desc" }, take: 20 }) : [];
  const proof = proofs.find((candidate) => (candidate.evidence as { requestId?: unknown } | null)?.requestId === row.id) ?? null;
  const refused = state === "rejected" && /^rejected:/.test(row.lastError || "");
  const submittedAt = new Date(evidence.submittedAt);

  return {
    host: domain.hostname,
    // The address the statement named when it was signed. An approval does not copy it, so its proof is asked next.
    accountEmail: (evidence.accountEmail || proof?.accountEmail || account.email || "unknown").toLowerCase(),
    reference: evidence.reference,
    requestId: row.id,
    version: requestStatementVersion(evidence),
    state: state === "rejected" && !refused ? "closed" : state,
    signer: evidence.signer,
    document: { fileName: cleanFileName(evidence.document.fileName), contentType: evidence.document.contentType, bytes: evidence.document.bytes, sha256: evidence.document.sha256 },
    submittedAt: Number.isNaN(submittedAt.getTime()) ? row.createdAt : submittedAt,
    ip: row.ip,
    userAgent: row.userAgent,
    decidedAt: row.usedAt,
    channel: typeof evidence.review?.channel === "string" ? evidence.review.channel : null,
    reason: refused ? (row.lastError || "").replace(/^rejected:\s*/, "") : null,
    validUntil: proof?.validUntil ?? null,
    endedAt: proof?.revokedAt ?? null,
    generatedAt: now,
  };
}

export type ManualError = "host" | "private" | "open" | "cap" | "confirm" | "doc-missing" | "doc-size" | "doc-type" | `signer-${SignerField}`;

export async function submitManualRequest(input: {
  domain: Domain;
  user: Account;
  fields: Record<string, unknown>;
  file: { name: string; bytes: Uint8Array } | null;
  confirmed: boolean;
  meta: RequestMeta;
}): Promise<{ ok: true; requestId: string } | { ok: false; error: ManualError }> {
  const { domain, user, meta } = input;
  if (!checkHost(domain.hostname, hostPolicy()).ok) return { ok: false, error: "host" };

  const open = await prisma.domainVerification.findFirst({ where: { domainId: domain.id, method: "manual", usedAt: null } });
  if (open) return { ok: false, error: "open" };
  const recent = await prisma.domainVerification.count({ where: { domainId: domain.id, method: "manual", createdAt: { gt: new Date(Date.now() - DAY) } } });
  if (recent >= REQUESTS_PER_DOMAIN_PER_DAY) return { ok: false, error: "cap" };

  const signer = parseSignerFields(input.fields);
  if (!signer.ok) return { ok: false, error: `signer-${signer.field}` };
  if (!input.file || input.file.bytes.length === 0) return { ok: false, error: "doc-missing" };
  if (input.file.bytes.length > MAX_DOCUMENT_BYTES) return { ok: false, error: "doc-size" };
  const type = detectDocumentType(input.file.bytes);
  if (!type) return { ok: false, error: "doc-type" };
  if (!input.confirmed) return { ok: false, error: "confirm" };
  // A host on a private or reserved address is never a target (D5), so nobody has to review a document for it.
  // A lookup that fails right now is no reason to refuse the upload: the approval checks again.
  const reachable = await publicAddressCheck(domain.hostname);
  if (!reachable.ok && reachable.error === "private") return { ok: false, error: "private" };

  const root = authorizationStorageRoot();
  const storedAs = `auth_${randomUUID()}.${type.ext}`;
  await fs.mkdir(root, { recursive: true });
  await fs.writeFile(path.join(root, storedAs), input.file.bytes, { mode: 0o600 });

  const submittedAt = new Date();
  const accountEmail = (user.email || "unknown").toLowerCase();
  const evidence: ManualEvidence = {
    signer: signer.signer,
    document: { fileName: cleanFileName(input.file.name), storedAs, sha256: sha256Hex(input.file.bytes), bytes: input.file.bytes.length, contentType: type.contentType },
    reference: publishInfo(domain).value,
    accountEmail,
    submittedAt: submittedAt.toISOString(),
    statementVersion: STATEMENT_VERSION,
  };

  let row: DomainVerification;
  try {
    row = await prisma.$transaction(async (tx) => {
      const created = await tx.domainVerification.create({
        data: {
          domainId: domain.id,
          method: "manual",
          tokenHash: evidence.document.sha256,
          expiresAt: new Date(submittedAt.getTime() + 30 * DAY),
          ip: meta.ip,
          userAgent: meta.userAgent ? meta.userAgent.slice(0, 190) : null,
          evidence: evidence as unknown as Prisma.InputJsonValue,
        },
      });
      await audit({
        tx,
        actor: customerActor(user.email),
        action: "domain.authorization.submit",
        target: `domain:${domain.id}`,
        userId: user.id,
        ip: meta.ip,
        userAgent: meta.userAgent,
        meta: { hostname: domain.hostname, requestId: created.id, documentSha256: evidence.document.sha256, signer: evidence.signer.name, organisation: evidence.signer.organisation },
      });
      return created;
    });
  } catch (error) {
    await fs.unlink(path.join(root, storedAs)).catch(() => undefined);
    throw error;
  }

  await tellDomainOwner({
    userId: domain.userId,
    kind: "verification",
    key: "verificationManualReceived",
    params: { host: domain.hostname },
    body: "",
    href: `/domains?domain=${domain.id}&method=manual`,
  });
  for (const address of staffAddresses()) {
    await sendVerificationMail({
      kind: "staff_authorization_review",
      to: address,
      subject: `Signed authorization waiting for review: ${domain.hostname}`,
      title: "A signed authorization is waiting for review",
      paragraphs: [
        `${accountEmail} uploaded a signed authorization for ${domain.hostname}. Signer: ${evidence.signer.name}, ${evidence.signer.title}, ${evidence.signer.organisation}.`,
        "Confirm the signer through a channel the requester did not supply, then approve or reject with a note.",
      ],
      cta: { label: "Open the review", href: `/admin/verifications?request=${row.id}` },
      dedupeKey: `authorization-review:${row.id}:${address}`,
    }).catch((error: unknown) => console.error("[verification] staff mail failed:", error instanceof Error ? error.message : error));
  }
  return { ok: true, requestId: row.id };
}

/** The stored document of a request, for a staff download. Null when the file is gone or the name is not ours. */
export async function readAuthorizationDocument(row: Pick<DomainVerification, "evidence">): Promise<{ bytes: Buffer; fileName: string; contentType: string } | null> {
  const evidence = asEvidence(row.evidence);
  if (!evidence || !STORED_NAME.test(evidence.document.storedAs)) return null;
  try {
    const bytes = await fs.readFile(path.join(authorizationStorageRoot(), evidence.document.storedAs));
    return { bytes, fileName: cleanFileName(evidence.document.fileName), contentType: evidence.document.contentType };
  } catch {
    return null;
  }
}

export type Reviewer = { email: string; actor: string; userId: string | null };

export type ReviewError = "missing" | "decided" | "self" | "channel" | "note" | "host" | "private" | "lookup";

type RequestWithOwner = DomainVerification & { domain: Domain & { user: { id: string; email: string | null } } };

async function loadOpenRequest(requestId: string): Promise<{ ok: true; row: RequestWithOwner; evidence: ManualEvidence } | { ok: false; error: "missing" | "decided" }> {
  const row = await prisma.domainVerification.findUnique({
    where: { id: requestId },
    include: { domain: { include: { user: { select: { id: true, email: true } } } } },
  });
  if (!row || row.method !== "manual") return { ok: false, error: "missing" };
  if (row.usedAt) return { ok: false, error: "decided" };
  const evidence = asEvidence(row.evidence);
  if (!evidence) return { ok: false, error: "missing" };
  return { ok: true, row, evidence };
}

function cleanNote(value: string) {
  return value.replace(/\s+/g, " ").trim().slice(0, 2000);
}

/** Staff may not decide on their own request (D6). */
function isRequester(reviewer: Reviewer, owner: { id: string; email: string | null }) {
  return (reviewer.userId !== null && reviewer.userId === owner.id) || (owner.email || "").toLowerCase() === reviewer.email.toLowerCase();
}

export async function approveManualRequest(input: { requestId: string; reviewer: Reviewer; channel: string; note: string; meta: RequestMeta }): Promise<{ ok: true; proofId: string; domainId: string; resumed: number } | { ok: false; error: ReviewError }> {
  const loaded = await loadOpenRequest(input.requestId);
  if (!loaded.ok) return { ok: false, error: loaded.error };
  const { row, evidence } = loaded;
  const domain = row.domain;
  if (isRequester(input.reviewer, domain.user)) return { ok: false, error: "self" };
  if (!isReviewChannel(input.channel)) return { ok: false, error: "channel" };
  const note = cleanNote(input.note);
  if (note.length < 10) return { ok: false, error: "note" };
  if (!checkHost(domain.hostname, hostPolicy()).ok) return { ok: false, error: "host" };
  // The host is resolved at the moment it becomes verified (D5): a signature does not make a
  // private or reserved address a target. A lookup that fails decides nothing: staff try again.
  const reachable = await publicAddressCheck(domain.hostname);
  if (!reachable.ok) return { ok: false, error: reachable.error };

  // A version 1 statement says "90 days from the date of signature". The upload is the
  // closest moment to the signature that we know, and never later than this approval.
  const statementVersion = requestStatementVersion(evidence);
  const signedBy = new Date(evidence.submittedAt);
  const validFrom = statementVersion === "1" && !Number.isNaN(signedBy.getTime()) ? signedBy : undefined;

  const review = { decision: "approved" as const, by: input.reviewer.email.toLowerCase(), at: new Date().toISOString(), channel: REVIEW_CHANNELS[input.channel], note };
  const proof = await completeVerification({
    domain,
    owner: domain.user,
    method: "manual",
    evidence: {
      requestId: row.id,
      signer: evidence.signer,
      document: evidence.document,
      reference: evidence.reference,
      submittedAt: evidence.submittedAt,
      statementVersion,
      addresses: reachable.addresses,
      review: { ...review, ip: input.meta.ip, userAgent: input.meta.userAgent },
    },
    // The proof carries the customer's address and browser, not the reviewer's.
    meta: { ip: row.ip, userAgent: row.userAgent },
    validFrom,
    attempt: { id: row.id, exclusive: true },
    audit: {
      actor: input.reviewer.actor,
      action: "domain.approve",
      ip: input.meta.ip,
      userAgent: input.meta.userAgent,
      meta: { requestId: row.id, channel: input.channel, note, documentSha256: evidence.document.sha256, statementVersion },
    },
  });
  if (!proof) return { ok: false, error: "decided" };

  // The customer is not in the portal when staff decide: this notice is also mailed (D16).
  const { resumed } = await afterVerified(domain, proof, {
    kind: "verification_approved",
    title: `Signed authorization for ${domain.hostname} approved`,
    lead: `Our staff confirmed the signer and approved the signed authorization for ${domain.hostname}. You can now choose this domain for a new assessment.`,
  });
  return { ok: true, proofId: proof.id, domainId: domain.id, resumed: resumed.length };
}

/**
 * Reject a request (D6). Like an approval it records what staff did to check it: the
 * channel through which the signer was contacted, or that the document alone decided it.
 */
export async function rejectManualRequest(input: { requestId: string; reviewer: Reviewer; channel: string; note: string; meta: RequestMeta }): Promise<{ ok: true; domainId: string } | { ok: false; error: ReviewError }> {
  const loaded = await loadOpenRequest(input.requestId);
  if (!loaded.ok) return { ok: false, error: loaded.error };
  const { row, evidence } = loaded;
  const domain = row.domain;
  if (isRequester(input.reviewer, domain.user)) return { ok: false, error: "self" };
  if (!isRejectionChannel(input.channel)) return { ok: false, error: "channel" };
  const note = cleanNote(input.note);
  if (note.length < 10) return { ok: false, error: "note" };

  const now = new Date();
  const review = { decision: "rejected" as const, by: input.reviewer.email.toLowerCase(), at: now.toISOString(), channel: REJECTION_CHANNELS[input.channel], note };
  const decided = await prisma.$transaction(async (tx) => {
    const closed = await tx.domainVerification.updateMany({
      where: { id: row.id, usedAt: null },
      data: { usedAt: now, lastError: `rejected: ${note}`.slice(0, 1000), evidence: { ...evidence, review } as unknown as Prisma.InputJsonValue },
    });
    if (closed.count === 0) return false;
    await audit({
      tx,
      actor: input.reviewer.actor,
      action: "domain.reject",
      target: `domain:${domain.id}`,
      userId: domain.userId,
      ip: input.meta.ip,
      userAgent: input.meta.userAgent,
      meta: { hostname: domain.hostname, requestId: row.id, channel: input.channel, note, documentSha256: evidence.document.sha256 },
    });
    return true;
  });
  if (!decided) return { ok: false, error: "decided" };

  await tellDomainOwner({
    userId: domain.userId,
    kind: "verification_rejected",
    key: "verificationManualRejected",
    params: { host: domain.hostname, note, period: /[.!?]$/.test(note) ? "no" : "yes" },
    body: "",
    href: `/domains?domain=${domain.id}&method=manual`,
    email: true,
  });
  return { ok: true, domainId: domain.id };
}
