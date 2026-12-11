// Delivery by link plus 48-hour code (contract D20).
// The link and the code return ciphertext only. The wrapped private key goes to the
// signed-in owner, or comes from a recovery kit that never leaves the customer.
// A code allows five unlocks, ten wrong codes lock it, and both counters are atomic.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { keyFromRecoveryKit, openDelivery, recoveryKitFor } from "../support/crypto.mjs";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { uniqueEmail } from "../support/factories.mjs";
import { Client, waitForApp } from "../support/http.mjs";
import { inbox, waitForMail } from "../support/mail.mjs";
import { bundleFile, customerWithReport, sha256Hex, unlock, visitor } from "../support/sealed.mjs";

before(async () => {
  await waitForApp();
});

after(async () => {
  await disconnect();
});

const row = (id) => prisma.deliveryCode.findUnique({ where: { id } });

test("link plus code returns ciphertext and envelope, and nothing that can open them", async () => {
  const report = await customerWithReport();
  const answer = await unlock(visitor(), report.token, report.code);
  assert.equal(answer.status, 200);
  assert.equal(answer.body.key, null, "a visitor who is not signed in gets no wrapped key");
  assert.equal(answer.body.keyId, report.key.keyId);
  assert.equal(answer.body.sha256, report.bundle.sha256);
  assert.equal(answer.body.bytes, report.bundle.bytes);
  assert.equal(sha256Hex(Buffer.from(answer.body.ciphertext, "base64")), report.bundle.sha256, "the ciphertext is the stored bundle");
  assert.deepEqual(answer.body.delivery, { expiresAt: report.delivery.expiresAt.toISOString(), downloads: 1, maxDownloads: 5 });
  assert.equal(answer.body.report.host, report.domain.hostname);
  assert.equal(answer.headers.get("cache-control"), "no-store");

  const everything = JSON.stringify(answer.body);
  assert.ok(!everything.includes("encryptedPrivateKey") && !everything.includes("kdfSalt"), "no key material anywhere in the answer");
  assert.ok(!everything.includes(report.plaintext.slice(20, 60)), "no plaintext in the answer");
  await assert.rejects(openDelivery(answer.body, report.passphrase), /No report key/);

  // With the recovery kit, which the customer keeps and the server never sees in this exchange, it opens.
  const kit = JSON.stringify(recoveryKitFor(report.key));
  const opened = await openDelivery(answer.body, report.passphrase, { key: keyFromRecoveryKit(kit) });
  assert.equal(opened.text, report.plaintext);
  await assert.rejects(openDelivery(answer.body, "not the passphrase", { key: keyFromRecoveryKit(kit) }), /Wrong passphrase/);

  const stored = await row(report.delivery.id);
  assert.equal(stored.downloads, 1);
  const events = await prisma.deliveryEvent.findMany({ where: { deliveryId: report.delivery.id } });
  assert.deepEqual(events.map((event) => event.kind), ["unlock"]);
  assert.match(events[0].ip, /^100\.64\./, "the access event records where it came from");
});

test("the signed-in owner of the run also gets the wrapped key", async () => {
  const report = await customerWithReport();
  const owner = new Client();
  await owner.loginAs(report.user.email);
  const answer = await unlock(owner, report.token, report.code);
  assert.equal(answer.status, 200);
  assert.deepEqual(answer.body.key, {
    keyId: report.key.keyId,
    publicKeySpki: report.key.publicKeySpki,
    encryptedPrivateKey: report.key.encryptedPrivateKey,
    kdfSalt: report.key.kdfSalt,
    kdfIters: report.key.kdfIters,
    retired: false,
  });
  assert.equal((await openDelivery(answer.body, report.passphrase)).text, report.plaintext);
});

test("another signed-in account gets the ciphertext but not the key", async () => {
  const report = await customerWithReport();
  const stranger = new Client();
  await stranger.loginAs(uniqueEmail("sealed-stranger"));
  const answer = await unlock(stranger, report.token, report.code);
  assert.equal(answer.status, 200);
  assert.equal(answer.body.key, null);
});

test("a code works exactly five times", async () => {
  const report = await customerWithReport();
  const client = visitor();
  const seen = [];
  for (let use = 1; use <= 5; use++) {
    const answer = await unlock(client, report.token, report.code);
    assert.equal(answer.status, 200, `unlock ${use}`);
    seen.push(answer.body.delivery.downloads);
  }
  assert.deepEqual(seen, [1, 2, 3, 4, 5]);
  const sixth = await unlock(client, report.token, report.code);
  assert.equal(sixth.status, 410);
  assert.equal(sixth.body.error, "This delivery code has reached its download limit");
  assert.equal(sixth.body.reason, "used", "the page explains it in the visitor's language");
  assert.equal(sixth.body.ciphertext, undefined);

  const stored = await row(report.delivery.id);
  assert.deepEqual({ downloads: stored.downloads, attempts: stored.attempts, locked: stored.lockedAt }, { downloads: 5, attempts: 0, locked: null });
  assert.equal(await prisma.deliveryEvent.count({ where: { deliveryId: report.delivery.id, kind: "unlock" } }), 5);
});

test("twelve requests at the same moment still give exactly five unlocks", async () => {
  const report = await customerWithReport();
  const answers = await Promise.all(Array.from({ length: 12 }, () => unlock(visitor(), report.token, report.code)));
  const statuses = answers.map((answer) => answer.status).sort();
  assert.deepEqual(statuses, [200, 200, 200, 200, 200, 410, 410, 410, 410, 410, 410, 410]);
  const counted = answers.filter((answer) => answer.status === 200).map((answer) => answer.body.delivery.downloads).sort();
  assert.deepEqual(counted, [1, 2, 3, 4, 5], "every unlock got its own number");
  assert.equal((await row(report.delivery.id)).downloads, 5);
  assert.equal(await prisma.deliveryEvent.count({ where: { deliveryId: report.delivery.id, kind: "unlock" } }), 5);
});

test("a custom limit is honoured: a code for two unlocks works twice", async () => {
  const report = await customerWithReport({ maxDownloads: 2 });
  const client = visitor();
  assert.equal((await unlock(client, report.token, report.code)).status, 200);
  assert.equal((await unlock(client, report.token, report.code)).status, 200);
  assert.equal((await unlock(client, report.token, report.code)).status, 410);
});

test("wrong codes are counted, the tenth locks the code, and the owner is told in the portal and by mail (K19)", async () => {
  const report = await customerWithReport();
  const since = Date.now();
  const host = report.domain.hostname;
  for (let attempt = 1; attempt <= 10; attempt++) {
    // Each from its own address: the per-address limit is tested separately.
    const answer = await unlock(visitor(), report.token, `WRNG-CODE-${String(attempt).padStart(4, "0")}`);
    assert.equal(answer.status, 401, `wrong code ${attempt}`);
    assert.equal(answer.body.error, "That delivery code is not correct");
    assert.equal(answer.body.reason, "wrong");
    assert.equal((await row(report.delivery.id)).attempts, attempt);
  }
  const locked = await row(report.delivery.id);
  assert.ok(locked.lockedAt, "locked after the tenth wrong code");
  assert.equal(locked.downloads, 0);

  const right = await unlock(visitor(), report.token, report.code);
  assert.equal(right.status, 423);
  assert.equal(right.body.error, "This delivery code is locked");
  assert.equal(right.body.reason, "locked");
  const more = await unlock(visitor(), report.token, "WRNG-CODE-9999");
  assert.equal(more.status, 423, "a locked code does not count further attempts");
  assert.equal((await row(report.delivery.id)).attempts, 10);

  const kinds = (await prisma.deliveryEvent.findMany({ where: { deliveryId: report.delivery.id } })).map((event) => event.kind);
  assert.equal(kinds.filter((kind) => kind === "wrong_code").length, 10);
  assert.equal(kinds.filter((kind) => kind === "locked").length, 1);
  const notices = await prisma.notification.findMany({ where: { userId: report.user.id, kind: "delivery_locked" } });
  assert.equal(notices.length, 1, "the owner gets one notification");
  const [notice] = notices;
  assert.equal(notice.title, `Delivery code locked for ${host}`);
  assert.equal(notice.href, `/assessments/${report.run.id}`);

  // The owner may not be looking at the portal while somebody tries codes on their link: the same message comes by mail.
  const mail = await waitForMail({ to: report.user.email, subject: `Delivery code locked for ${host}`, since });
  assert.ok(mail.text.includes(`The delivery code for the report on ${host} was entered wrongly 10 times and no longer works.`), mail.text);
  assert.ok(mail.text.includes("The sealed report itself is untouched. Request a new code from the run page"));
  assert.ok(mail.text.includes(`/assessments/${report.run.id}`), "the mail leads to the run page");
  assert.ok(!mail.text.includes(report.token) && !mail.text.includes(report.code), "the mail carries neither the link nor the code");
  // Once per lock: the attempt on the locked code above added nothing.
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal((await inbox({ to: report.user.email, subject: "Delivery code locked", since })).length, 1, "one mail for one lock");
});

test("wrong codes that arrive together are all counted, never pass ten, and the lock is told once (K19)", async () => {
  const report = await customerWithReport();
  const since = Date.now();
  const answers = await Promise.all(Array.from({ length: 16 }, (_, index) => unlock(visitor(), report.token, `WRNG-CODE-${index}`)));
  const statuses = answers.map((answer) => answer.status);
  assert.equal(statuses.filter((status) => status === 401).length, 10);
  assert.equal(statuses.filter((status) => status === 423).length, 6);
  const stored = await row(report.delivery.id);
  assert.equal(stored.attempts, 10);
  assert.ok(stored.lockedAt);
  assert.equal(await prisma.notification.count({ where: { userId: report.user.id, kind: "delivery_locked" } }), 1, "one notification, not one per request");
  await waitForMail({ to: report.user.email, subject: "Delivery code locked", since });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal((await inbox({ to: report.user.email, subject: "Delivery code locked", since })).length, 1, "and one mail");
});

test("the ninth request in ten minutes from one address is refused before it counts", async () => {
  const report = await customerWithReport();
  const client = visitor();
  for (let attempt = 1; attempt <= 8; attempt++) {
    assert.equal((await unlock(client, report.token, `WRNG-CODE-${attempt}`)).status, 401);
  }
  const limited = await unlock(client, report.token, report.code);
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get("retry-after")) >= 1);
  const stored = await row(report.delivery.id);
  assert.deepEqual({ attempts: stored.attempts, downloads: stored.downloads }, { attempts: 8, downloads: 0 });
  // Another address is not affected, and the code still works.
  assert.equal((await unlock(visitor(), report.token, report.code)).status, 200);
});

test("an expired code is refused and nothing is counted", async () => {
  const report = await customerWithReport({ expiresAt: new Date(Date.now() - 60_000) });
  const answer = await unlock(visitor(), report.token, report.code);
  assert.equal(answer.status, 410);
  assert.equal(answer.body.error, "This delivery code has expired");
  assert.equal(answer.body.reason, "expired");
  const wrong = await unlock(visitor(), report.token, "WRNG-CODE-0001");
  assert.equal(wrong.status, 410, "an expired code does not even check the code");
  const stored = await row(report.delivery.id);
  assert.deepEqual({ attempts: stored.attempts, downloads: stored.downloads }, { attempts: 0, downloads: 0 });
});

test("a code typed in lower case, without dashes, with spaces or with look-alike letters is accepted", async () => {
  const report = await customerWithReport({ code: "K7QM-3XPD-90T1" });
  for (const typed of ["k7qm-3xpd-90t1", "K7QM3XPD90T1", "  k7qm 3xpd 90t1 ", "K7QM-3XPD-9OTI", "k7qm3xpd9otl"]) {
    const answer = await unlock(visitor(), report.token, typed);
    assert.equal(answer.status, 200, JSON.stringify(typed));
  }
  const stored = await row(report.delivery.id);
  assert.deepEqual({ attempts: stored.attempts, downloads: stored.downloads }, { attempts: 0, downloads: 5 });
});

test("an unknown link and a malformed request are refused cleanly", async () => {
  const report = await customerWithReport();
  const unknown = await unlock(visitor(), "not-a-real-token", report.code);
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.error, "This delivery link is not valid");
  assert.equal(unknown.body.reason, "unknown");

  for (const body of ["null", "[]", '"code"', "{}", '{"code":""}', '{"code":5}', '{"code":null}', "not json"]) {
    const response = await visitor().fetch(`/api/delivery/${report.token}`, { method: "POST", headers: { "content-type": "application/json" }, body });
    assert.equal(response.status, 400, body);
    assert.ok((await response.json()).error);
  }
  const long = await unlock(visitor(), report.token, "X".repeat(5000));
  assert.equal(long.status, 401, "an absurdly long code is just a wrong code");
  const get = await visitor().fetch(`/api/delivery/${report.token}`);
  assert.equal(get.status, 405, "the code never travels in a URL");
  const stored = await row(report.delivery.id);
  assert.deepEqual({ attempts: stored.attempts, downloads: stored.downloads }, { attempts: 1, downloads: 0 });
});

test("a damaged bundle is not delivered and does not use up the code", async () => {
  const report = await customerWithReport();
  const file = bundleFile(report.bundle);
  const original = await fs.readFile(file);
  const damaged = Buffer.from(original);
  damaged[3] ^= 0xff;
  await fs.writeFile(file, damaged);
  try {
    const answer = await unlock(visitor(), report.token, report.code);
    assert.equal(answer.status, 410);
    assert.match(answer.body.error, /integrity check/);
    assert.equal(answer.body.reason, "damaged");
    assert.match(answer.body.error, /Nothing was used up/);
    assert.ok(answer.body.error.endsWith(`Contact support and name the tested site, ${report.domain.hostname}.`), answer.body.error);
    assert.equal(answer.body.ciphertext, undefined);
    assert.equal((await row(report.delivery.id)).downloads, 0);
    const audit = await prisma.auditLog.findFirst({ where: { action: "bundle.integrity_failed", target: `run:${report.run.id}` } });
    assert.ok(audit, "staff can see that a bundle failed its check");
    assert.equal(audit.actor, "system");

    // Truncated is damaged too.
    await fs.writeFile(file, original.subarray(0, original.length - 5));
    assert.equal((await unlock(visitor(), report.token, report.code)).status, 410);
    assert.equal((await row(report.delivery.id)).downloads, 0);
  } finally {
    await fs.writeFile(file, original);
  }
  const restored = await unlock(visitor(), report.token, report.code);
  assert.equal(restored.status, 200, "the same code works once the file is whole again");
  assert.equal(restored.body.delivery.downloads, 1);
});

test("a bundle whose file is gone is reported, not counted", async () => {
  const report = await customerWithReport();
  const file = bundleFile(report.bundle);
  const original = await fs.readFile(file);
  await fs.unlink(file);
  try {
    const answer = await unlock(visitor(), report.token, report.code);
    assert.equal(answer.status, 410);
    assert.match(answer.body.error, /not available/);
    // The delivery page shows the tested site, not a run id, so that is what the message asks support to be told (K31).
    assert.equal(
      answer.body.error,
      `The encrypted bundle is not available. Nothing was used up. Contact support and name the tested site, ${report.domain.hostname}.`,
    );
    assert.ok(!/run id/i.test(answer.body.error));
    assert.equal((await row(report.delivery.id)).downloads, 0);
  } finally {
    await fs.writeFile(file, original);
  }
});

test("a bundle is found by file name, by its old absolute path, and by a path from another machine", async () => {
  const report = await customerWithReport();
  const name = path.basename(report.bundle.storageKey);
  assert.ok(path.isAbsolute(report.bundle.storageKey), "the fixture stores an absolute path, like rows from before the change");
  assert.equal((await unlock(visitor(), report.token, report.code)).status, 200, "absolute path inside the storage root");

  for (const storageKey of [name, `C:\\old-server\\apps\\web\\data\\reports\\${name}`, `/srv/old-server/data/reports/${name}`]) {
    await prisma.reportBundle.update({ where: { id: report.bundle.id }, data: { storageKey } });
    const answer = await unlock(visitor(), report.token, report.code);
    assert.equal(answer.status, 200, storageKey);
    assert.equal(answer.body.sha256, report.bundle.sha256);
  }

  // A key that tries to leave the storage root is never followed.
  const outside = path.join(TEST.reportStorageDir, "..", "outside-the-root.bin");
  await fs.writeFile(outside, await fs.readFile(bundleFile(report.bundle)));
  try {
    await prisma.reportBundle.update({ where: { id: report.bundle.id }, data: { storageKey: "../outside-the-root.bin" } });
    const answer = await unlock(visitor(), report.token, report.code);
    assert.equal(answer.status, 410, "a traversal key is treated as a missing bundle");
  } finally {
    await fs.unlink(outside).catch(() => undefined);
    await prisma.reportBundle.update({ where: { id: report.bundle.id }, data: { storageKey: name } });
  }
});
