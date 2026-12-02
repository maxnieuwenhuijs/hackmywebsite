// Arrange test state straight in the test database. Use these to set the scene
// quickly; the behaviour under test should still go through the real HTTP/UI path.
//
// Every test should create its own customer with uniqueEmail(), so tests never
// share wallets, domains, keys or notifications.

import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { prisma } from "./db.mjs";
import { TEST } from "./env.mjs";
import { createReportKey, sealForKey } from "./crypto.mjs";

const DAY = 24 * 60 * 60 * 1000;

export function unique(prefix = "t") {
  return `${prefix}-${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
}

export function uniqueEmail(prefix = "user") {
  return `${unique(prefix)}@e2e.test`;
}

export function uniqueHost(prefix = "site") {
  return `${unique(prefix)}.e2e.test`;
}

/**
 * A customer as the app would have created it after sign-in.
 * Options: balanceCents (adds a paid top-up with its credit lot and ledger row),
 * verifiedDomain (true for a random host, or a hostname), reportKeyPassphrase.
 * Returns { user, wallet, domain, key, passphrase }.
 */
export async function createCustomer({
  email = uniqueEmail(),
  name,
  role = "USER",
  balanceCents = 0,
  verifiedDomain = false,
  reportKeyPassphrase = null,
} = {}) {
  const user = await prisma.user.create({
    data: { email, name: name ?? email.split("@")[0], role, emailVerified: new Date() },
  });
  let wallet = await prisma.wallet.create({ data: { userId: user.id, balanceCents: 0 } });
  if (balanceCents > 0) wallet = await addBalance(user.id, balanceCents);
  const domain = verifiedDomain
    ? await createVerifiedDomain(user.id, verifiedDomain === true ? uniqueHost() : verifiedDomain)
    : null;
  const key = reportKeyPassphrase ? await createUserKey(user.id, reportKeyPassphrase) : null;
  return { user, wallet, domain, key, passphrase: reportKeyPassphrase };
}

/** Mirrors creditTopup() in src/lib/wallet.ts: payment, credit lot, wallet balance, TOPUP ledger row. */
export async function addBalance(userId, cents, { expiresInDays = 42 } = {}) {
  const wallet = await prisma.wallet.findUniqueOrThrow({ where: { userId } });
  const payment = await prisma.payment.create({
    data: { userId, provider: "test", providerId: `test-${randomUUID()}`, amountCents: cents, status: "PAID", raw: { mode: "test" } },
  });
  await prisma.creditLot.create({
    data: { userId, cents, remainingCents: cents, source: "test", paymentId: payment.id, expiresAt: new Date(Date.now() + expiresInDays * DAY) },
  });
  const balance = wallet.balanceCents + cents;
  await prisma.ledgerEntry.create({
    data: { userId, kind: "TOPUP", amountCents: cents, balanceAfterCents: balance - wallet.heldCents, meta: { paymentId: payment.id, provider: "test" } },
  });
  return prisma.wallet.update({ where: { userId }, data: { balanceCents: balance } });
}

/**
 * A verified domain with its ownership proof, as a successful email verification leaves it.
 * The default method is "email": the re-check at run start is then status and expiry only
 * and needs no network. A fixture with method "dns", "file" or "meta" passes the re-check
 * only when the test also publishes the value on the fake servers (tests/support/verify.mjs).
 * Pass a negative expiresInDays for a lapsed verification.
 */
export async function createVerifiedDomain(userId, hostname = uniqueHost(), { method = "email", expiresInDays = 90 } = {}) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  const verifiedAt = new Date();
  const expiresAt = new Date(Date.now() + expiresInDays * DAY);
  const domain = await prisma.domain.create({
    data: { userId, hostname, status: "VERIFIED", method, verifiedMethod: method, verifiedAt, expiresAt },
  });
  const evidence = { method, hostname, mailbox: `security@${hostname}`, mode: "test-fixture" };
  const proof = await prisma.ownershipProof.create({
    data: {
      domainId: domain.id,
      userId,
      accountEmail: (user.email || "").toLowerCase(),
      hostname,
      method,
      evidence,
      evidenceHash: createHash("sha256").update(JSON.stringify(evidence)).digest("hex"),
      scope: { hosts: [hostname, `www.${hostname}`], scheme: "https", port: 443 },
      ip: "100.64.0.1",
      userAgent: "test-fixture",
      verifiedAt,
      validUntil: expiresAt,
    },
  });
  return prisma.domain.update({
    where: { id: domain.id },
    data: { evidence: { proofId: proof.id, method, verifiedAt: verifiedAt.toISOString() } },
  });
}

/** A report key exactly as the browser would have registered it. Takes about a second (600,000 PBKDF2 rounds). */
export async function createUserKey(userId, passphrase) {
  const material = await createReportKey(passphrase);
  return prisma.userKey.create({
    data: {
      userId,
      keyId: `rk_${randomBytes(12).toString("hex")}`,
      publicKeySpki: material.publicKeySpki,
      encryptedPrivateKey: material.encryptedPrivateKey,
      kdfSalt: material.kdfSalt,
      kdfIters: material.kdfIters,
    },
  });
}

export function hashDeliveryCode(code) {
  return createHmac("sha256", TEST.deliveryCodePepper).update(code.trim().toUpperCase()).digest("hex");
}

export function hashDeliveryToken(token) {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * A finished run with a sealed bundle on disk and one delivery code, without
 * going through the worker. For delivery tests that need exact control over
 * expiry, download limits or lock state.
 * Returns { run, bundle, delivery, token, code, plaintext }.
 */
export async function createSealedReport({
  user,
  domain,
  key,
  plaintext = `<!doctype html><title>Test report</title><h1>Sealed test report ${randomUUID()}</h1>`,
  code = "TEST-CODE-0001",
  maxDownloads = 5,
  expiresAt = new Date(Date.now() + 2 * DAY),
  budgetCents = 5_000,
  chargedCents = 3_000,
} = {}) {
  const run = await prisma.run.create({
    data: {
      userId: user.id,
      domainId: domain.id,
      url: `https://${domain.hostname}/`,
      host: domain.hostname,
      tier: "RECON",
      mode: "RECON",
      engine: "SWARM",
      status: "COMPLETE",
      customerBudgetCents: budgetCents,
      internalCapCents: Math.round(budgetCents / 12.5),
      chargedCents,
      startedAt: new Date(Date.now() - 20 * 60 * 1000),
      finishedAt: new Date(),
      findings: [{ title: "Fixture finding", severity: "high", status: "confirmed", endpoint: "/fixture" }],
      briefingPlan: { thresholds: [50], version: 1 },
    },
  });
  const sealed = await sealForKey({ keyId: key.keyId, publicKeySpki: key.publicKeySpki, plaintext });
  const bundleId = `report_${randomUUID()}`;
  await fs.mkdir(TEST.reportStorageDir, { recursive: true });
  const storageKey = path.join(TEST.reportStorageDir, `${bundleId}.bin`);
  const ciphertext = Buffer.from(sealed.ciphertext, "base64");
  await fs.writeFile(storageKey, ciphertext);
  const bundle = await prisma.reportBundle.create({
    data: {
      id: bundleId,
      runId: run.id,
      keyId: key.keyId,
      storageKey,
      envelope: sealed.envelope,
      sha256: sealed.sha256,
      bytes: ciphertext.length,
      plaintextDeletedAt: new Date(),
    },
  });
  const token = randomBytes(32).toString("base64url");
  const delivery = await prisma.deliveryCode.create({
    data: {
      bundleId: bundle.id,
      userId: user.id,
      codeHmac: hashDeliveryCode(code),
      tokenHash: hashDeliveryToken(token),
      expiresAt,
      maxDownloads,
    },
  });
  return { run, bundle, delivery, token, code, plaintext };
}
