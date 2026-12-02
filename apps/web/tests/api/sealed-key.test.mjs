// The report key (contract D21): registering the first key, refusing a weak or
// malformed one, and replacing a key so that old reports stay readable with the old
// passphrase while new reports are sealed to the new key.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createPublicKey, randomBytes, randomUUID } from "node:crypto";
import { createReportKey, openDelivery } from "../support/crypto.mjs";
import { disconnect, prisma } from "../support/db.mjs";
import { createCustomer, createSealedReport, uniqueEmail } from "../support/factories.mjs";
import { Client, waitForApp } from "../support/http.mjs";
import { customerWithReport, unlock } from "../support/sealed.mjs";

before(async () => {
  await waitForApp();
});

after(async () => {
  await disconnect();
});

async function post(client, body) {
  const response = await client.postJson("/api/report-key", body);
  return { status: response.status, body: await response.json().catch(() => null) };
}

async function signedIn(email = uniqueEmail("sealed-key")) {
  const client = new Client();
  await client.loginAs(email);
  const user = await prisma.user.findUnique({ where: { email } });
  return { client, user, email };
}

const activeKeys = (userId) => prisma.userKey.findMany({ where: { userId, revokedAt: null } });

test("a visitor who is not signed in cannot register a key", async () => {
  const answer = await post(new Client(), await createReportKey(`passphrase ${randomUUID()}`));
  assert.equal(answer.status, 401);
});

test("the first key is stored as the browser sent it, and the passphrase is nowhere", async () => {
  const { client, user, email } = await signedIn();
  const passphrase = `first key passphrase ${randomUUID()}`;
  const material = await createReportKey(passphrase);
  const answer = await post(client, material);
  assert.equal(answer.status, 200);
  assert.match(answer.body.keyId, /^rk_[0-9a-f]{24}$/);
  assert.equal(answer.body.replaced, null);

  const [key] = await activeKeys(user.id);
  assert.equal(key.keyId, answer.body.keyId);
  assert.equal(key.publicKeySpki, material.publicKeySpki);
  assert.equal(key.encryptedPrivateKey, material.encryptedPrivateKey);
  assert.equal(key.kdfIters, 600_000);
  assert.equal(key.rotatedFrom, null);
  const modulus = createPublicKey({ key: Buffer.from(key.publicKeySpki, "base64"), format: "der", type: "spki" }).asymmetricKeyDetails.modulusLength;
  assert.equal(modulus, 3072, "new keys are RSA 3072");
  assert.ok(!JSON.stringify(key).includes(passphrase));

  const audit = await prisma.auditLog.findFirst({ where: { userId: user.id, action: "report_key.create" } });
  assert.equal(audit.actor, `customer:${email}`);
  assert.equal(audit.target, `user:${user.id}`);
  assert.deepEqual(audit.meta, { keyId: key.keyId });
});

test("a second key is refused unless the customer asks to replace the first", async () => {
  const { client, user } = await signedIn();
  const first = await post(client, await createReportKey(`first ${randomUUID()}`));
  assert.equal(first.status, 200);
  const second = await post(client, await createReportKey(`second ${randomUUID()}`));
  assert.equal(second.status, 409);
  assert.deepEqual(second.body, { error: "already_configured", keyId: first.body.keyId });
  const keys = await activeKeys(user.id);
  assert.deepEqual(keys.map((key) => key.keyId), [first.body.keyId]);
});

test("two registrations at the same moment leave exactly one key", async () => {
  const { client, user } = await signedIn();
  const [one, two] = await Promise.all([createReportKey(`one ${randomUUID()}`), createReportKey(`two ${randomUUID()}`)]);
  const answers = await Promise.all([post(client, one), post(client, two)]);
  assert.deepEqual(answers.map((answer) => answer.status).sort(), [200, 409]);
  assert.equal((await activeKeys(user.id)).length, 1);
  assert.equal(await prisma.userKey.count({ where: { userId: user.id } }), 1);
});

test("a weak, old-style or malformed key is refused with a reason", async () => {
  const { client, user } = await signedIn();
  const good = await createReportKey(`good ${randomUUID()}`);
  const small = await createReportKey(`small ${randomUUID()}`, { modulusLength: 2048 });
  const cases = [
    ["a 2048-bit key", small, /3072/],
    ["too few key-stretching rounds", { ...good, kdfIters: 100_000 }, /iterations/],
    ["a public key in base64url", { ...good, publicKeySpki: Buffer.from(good.publicKeySpki, "base64").toString("base64url") }, /public key/],
    ["random bytes as public key", { ...good, publicKeySpki: randomBytes(422).toString("base64") }, /public key/],
    ["a private key that is not the expected blob", { ...good, encryptedPrivateKey: JSON.stringify({ iv: "x", ciphertext: "y" }) }, /private key/],
    ["a short salt", { ...good, kdfSalt: randomBytes(4).toString("base64") }, /salt/],
    ["an empty object", {}, /public key/],
    ["null", null, /Invalid body/],
  ];
  for (const [name, body, reason] of cases) {
    const answer = await post(client, body);
    assert.equal(answer.status, 400, name);
    assert.match(answer.body.error, reason, `${name}: ${answer.body.error}`);
  }
  assert.equal((await activeKeys(user.id)).length, 0, "nothing was stored");
  const malformed = await client.fetch("/api/report-key", { method: "POST", headers: { "content-type": "application/json" }, body: "not json" });
  assert.equal(malformed.status, 400);
});

test("replacing the key retires the old one, and each report opens with the passphrase of its own key", async () => {
  const oldPassphrase = `old passphrase ${randomUUID()}`;
  const report = await customerWithReport({ passphrase: oldPassphrase });
  const owner = new Client();
  await owner.loginAs(report.user.email);

  const newPassphrase = `new passphrase ${randomUUID()}`;
  const replaced = await post(owner, { ...(await createReportKey(newPassphrase)), replace: true });
  assert.equal(replaced.status, 200);
  assert.equal(replaced.body.replaced, report.key.keyId);
  assert.notEqual(replaced.body.keyId, report.key.keyId);

  const keys = await prisma.userKey.findMany({ where: { userId: report.user.id }, orderBy: { createdAt: "asc" } });
  assert.equal(keys.length, 2);
  const [oldKey, newKey] = keys;
  assert.ok(oldKey.revokedAt, "the old key is retired");
  assert.equal(newKey.revokedAt, null);
  assert.equal(newKey.keyId, replaced.body.keyId);
  assert.equal(newKey.rotatedFrom, oldKey.keyId, "the new key records which key it replaced");
  assert.deepEqual((await activeKeys(report.user.id)).map((key) => key.keyId), [newKey.keyId], "new runs seal to the new key");

  const audit = await prisma.auditLog.findFirst({ where: { userId: report.user.id, action: "report_key.replace" } });
  assert.deepEqual(audit.meta, { from: oldKey.keyId, to: newKey.keyId });
  const notice = await prisma.notification.findFirst({ where: { userId: report.user.id, kind: "report_key_replaced" } });
  assert.ok(notice, "the owner is told that the key changed");

  // The report from before the change is still sealed to the old key and still opens with the old passphrase.
  const before = await unlock(owner, report.token, report.code);
  assert.equal(before.status, 200);
  assert.equal(before.body.keyId, oldKey.keyId);
  assert.equal(before.body.key.keyId, oldKey.keyId);
  assert.equal(before.body.key.retired, true);
  assert.equal((await openDelivery(before.body, oldPassphrase)).text, report.plaintext);
  await assert.rejects(openDelivery(before.body, newPassphrase), /Wrong passphrase/);

  // A report sealed after the change opens with the new passphrase only.
  const later = await createSealedReport({ user: report.user, domain: report.domain, key: newKey, code: "LATER-CODE-0001" });
  const after = await unlock(owner, later.token, later.code);
  assert.equal(after.status, 200);
  assert.equal(after.body.key.keyId, newKey.keyId);
  assert.equal(after.body.key.retired, false);
  assert.equal((await openDelivery(after.body, newPassphrase)).text, later.plaintext);
  await assert.rejects(openDelivery(after.body, oldPassphrase), /Wrong passphrase/);
  // The old key cannot open the new report even with its own passphrase.
  await assert.rejects(openDelivery(after.body, oldPassphrase, { key: oldKey }), /Wrong key/);
});

test("a key can be replaced more than once and every step is recorded", async () => {
  const { client, user } = await signedIn();
  const ids = [];
  for (const step of [false, true, true]) {
    const material = await createReportKey(`chain ${randomUUID()}`);
    const answer = await post(client, step ? { ...material, replace: true } : material);
    assert.equal(answer.status, 200);
    ids.push(answer.body.keyId);
  }
  const keys = await prisma.userKey.findMany({ where: { userId: user.id }, orderBy: { createdAt: "asc" } });
  assert.deepEqual(keys.map((key) => [key.keyId, key.rotatedFrom, Boolean(key.revokedAt)]), [
    [ids[0], null, true],
    [ids[1], ids[0], true],
    [ids[2], ids[1], false],
  ]);
});

test("replace on an account without a key simply creates the first key", async () => {
  const { client, user } = await signedIn();
  const answer = await post(client, { ...(await createReportKey(`fresh ${randomUUID()}`)), replace: true });
  assert.equal(answer.status, 200);
  assert.equal(answer.body.replaced, null);
  const [key] = await activeKeys(user.id);
  assert.equal(key.rotatedFrom, null);
});

test("one customer cannot touch another customer's key", async () => {
  const victim = await createCustomer({ email: uniqueEmail("sealed-victim"), reportKeyPassphrase: `victim ${randomUUID()}` });
  const { client } = await signedIn();
  const answer = await post(client, { ...(await createReportKey(`attacker ${randomUUID()}`)), replace: true });
  assert.equal(answer.status, 200, "the attacker only changed their own account");
  const keys = await prisma.userKey.findMany({ where: { userId: victim.user.id } });
  assert.deepEqual(keys.map((key) => [key.keyId, key.revokedAt]), [[victim.key.keyId, null]]);
});
