// The role-mailbox method end to end: the mail, the proof it leaves behind,
// wrong codes, lock, expiry, reuse, the send quotas and the pause (D1, D2, D7, and
// S4 of docs/SIMULATION-OPEN-DECISIONS.md, which role-mailbox-hardening.test.mjs covers in full).

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { disconnect, prisma } from "../support/db.mjs";
import { uniqueEmail, uniqueHost } from "../support/factories.mjs";
import { waitForApp } from "../support/http.mjs";
import { inbox, waitForMail } from "../support/mail.mjs";
import {
  addDomain,
  adminClient,
  captureForm,
  codeFromMail,
  dns,
  domainPage,
  domainUrl,
  enterCode,
  getPage,
  networkReady,
  otherCode,
  outcome,
  pageText,
  sendCode,
  signedInCustomer,
  submitForged,
  verifiedDomainFixture,
} from "../support/verify.mjs";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

// Known before the tests are declared, because a test decides at declaration whether it is skipped.
await waitForApp();
const network = await networkReady();
const needsNetwork = () => (network.ready ? false : `skipped: ${network.reason}`);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

before(async () => {
  await waitForApp();
});

after(async () => {
  await disconnect();
});

const domainRow = (id) => prisma.domain.findUniqueOrThrow({ where: { id } });
const codeRows = (domainId) => prisma.domainVerification.findMany({ where: { domainId, method: "email" }, orderBy: { createdAt: "asc" } });
const auditRows = (domainId, action) => prisma.auditLog.findMany({ where: { target: `domain:${domainId}`, action }, orderBy: { createdAt: "asc" } });

async function customerWithDomain(prefix = "mail") {
  const customer = await signedInCustomer(uniqueEmail(prefix));
  const host = uniqueHost(prefix);
  const added = await addDomain(customer.client, host);
  assert.equal(added.notice, "added");
  return { ...customer, host, domainId: added.domain };
}

async function requestCode({ client, domainId, host }, mailbox = `security@${host}`) {
  const since = Date.now();
  const sent = await sendCode(client, domainId, mailbox);
  assert.equal(sent.notice, "sent", JSON.stringify(sent));
  const message = await waitForMail({ to: mailbox, since });
  return { message, code: codeFromMail(message) };
}

test("the mail says who asked, for which host, what the code authorizes, and has no button", async () => {
  const customer = await customerWithDomain();
  const { message, code } = await requestCode(customer);

  assert.equal(message.subject, `Verification code for ${customer.host}`);
  assert.deepEqual(message.to, [`security@${customer.host}`]);
  for (const part of [message.text, message.html]) {
    assert.ok(part.includes(customer.email), "names the account that asked");
    assert.ok(part.includes(customer.host), "names the host");
    assert.match(part, /may order active security testing of/, "says what entering the code authorizes");
    assert.match(part, /Do not share this code/);
    assert.match(part, /abuse@/, "gives the abuse contact");
    assert.match(part, /expires in 15 minutes/);
    assert.ok(part.includes(code));
  }
  assert.ok(!/<a\s/i.test(message.html), "no link and no button in a mail that carries a code");
  for (const part of [message.text, message.html]) {
    assert.ok(!part.includes("/domains") && !part.includes("/login"), "nothing that leads the reader into the portal");
  }
  assert.match(code, /^\d{8}$/);
});

test("the right code verifies the domain for 90 days and leaves one complete proof (D7)", async () => {
  const customer = await customerWithDomain();
  const { code } = await requestCode(customer);
  const before = Date.now();

  const verified = await enterCode(customer.client, customer.domainId, ` ${code.slice(0, 3)} ${code.slice(3)} `);
  assert.equal(verified.status, 303);
  assert.equal(verified.notice, "verified");

  const domain = await domainRow(customer.domainId);
  assert.equal(domain.status, "VERIFIED");
  assert.equal(domain.verifiedMethod, "email");
  const days = (domain.expiresAt.getTime() - before) / DAY;
  assert.ok(days > 89.9 && days < 90.1, `valid for 90 days (got ${days})`);

  const proofs = await prisma.ownershipProof.findMany({ where: { domainId: domain.id } });
  assert.equal(proofs.length, 1, "exactly one proof row");
  const [proof] = proofs;
  assert.equal(proof.method, "email");
  assert.equal(proof.accountEmail, customer.email);
  assert.equal(proof.userId, customer.user.id);
  assert.equal(proof.hostname, customer.host);
  assert.equal(proof.ip, customer.client.ip, "the address the proof came from");
  assert.ok(proof.userAgent, "the user agent is recorded");
  assert.equal(proof.evidence.mailbox, `security@${customer.host}`, "the mailbox the code went to");
  assert.ok(proof.evidence.codeSentAt && proof.evidence.codeConfirmedAt);
  assert.ok(proof.evidence.outboxId, "the mail that carried the code can be found again");
  assert.match(proof.evidenceHash, /^[0-9a-f]{64}$/);
  assert.deepEqual(proof.scope.hosts, [customer.host, `www.${customer.host}`]);
  assert.equal(proof.verifiedAt.getTime(), domain.verifiedAt.getTime());
  assert.equal(proof.validUntil.getTime(), domain.expiresAt.getTime());
  assert.equal(proof.revokedAt, null);
  assert.ok(!JSON.stringify(proof).includes(`"${code}"`), "the code itself is not part of the record");
  assert.equal(domain.evidence.proofId, proof.id);

  const [sendAudit] = await auditRows(domain.id, "domain.code.send");
  assert.equal(sendAudit.actor, `customer:${customer.email}`);
  assert.equal(sendAudit.meta.mailbox, `security@${customer.host}`);
  assert.equal(sendAudit.ip, customer.client.ip);
  const [verifyAudit] = await auditRows(domain.id, "domain.verify");
  assert.equal(verifyAudit.actor, `customer:${customer.email}`);
  assert.equal(verifyAudit.meta.method, "email");
  assert.equal(verifyAudit.meta.proofId, proof.id);
  assert.ok(!JSON.stringify([sendAudit.meta, verifyAudit.meta]).includes(code), "no code in the audit trail");

  const notification = await prisma.notification.findFirst({ where: { userId: customer.user.id, title: `${customer.host} verified` } });
  assert.ok(notification, "the customer is told in the portal");

  const page = await domainPage(customer.client, domain.id);
  assert.match(page.html, /data-state="verified"/);
  assert.match(page.html, /Proof on record/);
  assert.ok(page.html.includes(`security@${customer.host}`), "the page says which mailbox proved it");
});

test("the code cannot be used twice", async () => {
  const customer = await customerWithDomain();
  const { code } = await requestCode(customer);
  assert.equal((await enterCode(customer.client, customer.domainId, code)).notice, "verified");
  const again = await enterCode(customer.client, customer.domainId, code);
  assert.equal(again.error, "no-code");
  assert.equal((await prisma.ownershipProof.count({ where: { domainId: customer.domainId } })), 1, "still one proof");
});

test("five wrong codes lock the code, and then even the right one is refused", async () => {
  const customer = await customerWithDomain();
  const { code } = await requestCode(customer);

  for (let attempt = 1; attempt <= 4; attempt++) {
    const wrong = await enterCode(customer.client, customer.domainId, otherCode(code, attempt));
    assert.equal(wrong.error, "code-wrong", `wrong try ${attempt}`);
  }
  const fifth = await enterCode(customer.client, customer.domainId, otherCode(code, 5));
  assert.equal(fifth.error, "code-locked", "the fifth wrong try locks the code");

  const right = await enterCode(customer.client, customer.domainId, code);
  assert.ok(["no-code", "code-locked"].includes(right.error), `the right code is refused after the lock (got ${JSON.stringify(right)})`);
  assert.equal((await domainRow(customer.domainId)).status, "PENDING");

  const [row] = await codeRows(customer.domainId);
  assert.equal(row.attempts, 5, "attempts are counted in the database");
  assert.ok(row.usedAt, "the code is closed");
  assert.match(row.lastError, /locked/);
  assert.equal((await auditRows(customer.domainId, "domain.code.locked")).length, 1, "a lock is audited");

  // A new code works again.
  const fresh = await requestCode(customer);
  assert.equal((await enterCode(customer.client, customer.domainId, fresh.code)).notice, "verified");
});

test("garbage in the code field is refused without spending a try", async () => {
  const customer = await customerWithDomain();
  await requestCode(customer);
  for (const input of ["", "123456", "1234567", "123456789", "abcdefgh", "12 34"]) {
    const result = await enterCode(customer.client, customer.domainId, input || " ");
    assert.equal(result.error, "code-format", JSON.stringify(input));
  }
  const [row] = await codeRows(customer.domainId);
  assert.equal(row.attempts, 0);
});

test("a code expires after 15 minutes", async () => {
  const customer = await customerWithDomain();
  const { code } = await requestCode(customer);
  const [row] = await codeRows(customer.domainId);
  const minutes = (row.expiresAt.getTime() - row.createdAt.getTime()) / 60_000;
  assert.ok(minutes > 14.5 && minutes < 15.5, `the code lives 15 minutes (got ${minutes})`);

  await prisma.domainVerification.update({ where: { id: row.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
  const late = await enterCode(customer.client, customer.domainId, code);
  assert.equal(late.error, "code-expired");
  assert.equal((await domainRow(customer.domainId)).status, "PENDING");
  assert.equal((await enterCode(customer.client, customer.domainId, code)).error, "no-code", "an expired code is closed for good");
});

test("a new code replaces the previous one", async () => {
  const customer = await customerWithDomain();
  const first = await requestCode(customer, `admin@${customer.host}`);
  const second = await requestCode(customer, `hostmaster@${customer.host}`);
  if (first.code !== second.code) {
    assert.equal((await enterCode(customer.client, customer.domainId, first.code)).error, "code-wrong", "the first code no longer counts");
  }
  assert.equal((await enterCode(customer.client, customer.domainId, second.code)).notice, "verified");
  const proof = await prisma.ownershipProof.findFirstOrThrow({ where: { domainId: customer.domainId } });
  assert.equal(proof.evidence.mailbox, `hostmaster@${customer.host}`, "the proof names the mailbox of the code that was used");
});

test("accounts that do not own the host share three codes per hour for it, counted in the database (S4)", async () => {
  const customer = await customerWithDomain();
  const since = Date.now();
  // Three different role mailboxes: asking the same mailbox twice in a row is a double submit, not a new request.
  const mailboxes = ["admin", "hostmaster", "webmaster"].map((role) => `${role}@${customer.host}`);
  for (const mailbox of mailboxes) {
    const sent = await sendCode(customer.client, customer.domainId, mailbox);
    assert.equal(sent.notice, "sent", mailbox);
  }
  const fourth = await sendCode(customer.client, customer.domainId, `security@${customer.host}`);
  assert.equal(fourth.error, "host-cap");
  const message = pageText(await (await getPage(customer.client, `/domains?domain=${customer.domainId}&method=email&error=host-cap`)).text());
  assert.ok(message.includes("Too many codes were requested for this domain. Try again later."), "the sentence of S4");
  await pause(800);
  for (const mailbox of mailboxes) assert.equal((await inbox({ to: mailbox, since })).length, 1, mailbox);
  assert.equal((await inbox({ to: `security@${customer.host}`, since })).length, 0, "the fourth request sent nothing");
  const rows = await codeRows(customer.domainId);
  assert.equal(rows.length, 3);
  assert.ok(rows.every((row) => row.evidence.requestedAs === "other"), "each request is marked as one that does not come from an owner");

  // The quota is a database count: an hour later the customer can ask again.
  await prisma.domainVerification.updateMany({ where: { domainId: customer.domainId }, data: { createdAt: new Date(Date.now() - 61 * 60 * 1000) } });
  assert.equal((await sendCode(customer.client, customer.domainId, `security@${customer.host}`)).notice, "sent");
});

test("a verified owner can request five codes per hour for its host, counted in the database (S4)", async () => {
  const customer = await signedInCustomer(uniqueEmail("owner-cap"));
  const host = uniqueHost("owner-cap");
  const { domain } = await verifiedDomainFixture(customer.user, host);
  const since = Date.now();
  const mailboxes = ["admin", "administrator", "hostmaster", "postmaster", "webmaster"].map((role) => `${role}@${host}`);
  for (const mailbox of mailboxes) assert.equal((await sendCode(customer.client, domain.id, mailbox)).notice, "sent", mailbox);
  const sixth = await sendCode(customer.client, domain.id, `security@${host}`);
  assert.equal(sixth.error, "send-cap");
  await pause(800);
  assert.equal((await inbox({ to: `security@${host}`, since })).length, 0, "the sixth request sent nothing");
  const rows = await codeRows(domain.id);
  assert.equal(rows.length, 5);
  assert.ok(rows.every((row) => row.evidence.requestedAs === "owner"), "each request is marked as the owner's, so it never counts against the others");

  await prisma.domainVerification.updateMany({ where: { domainId: domain.id }, data: { createdAt: new Date(Date.now() - 61 * 60 * 1000) } });
  assert.equal((await sendCode(customer.client, domain.id, `security@${host}`)).notice, "sent");
});

test("accounts that do not own the host share ten codes per 24 hours for it (S4)", async () => {
  const host = uniqueHost("shared");
  const customers = [];
  for (let index = 0; index < 3; index++) {
    const customer = await signedInCustomer(uniqueEmail("shared"));
    const added = await addDomain(customer.client, host);
    assert.equal(added.notice, "added", "every account can add the same host");
    customers.push({ ...customer, domainId: added.domain });
  }
  // Two other accounts already asked nine times today (arranged directly, to keep the test fast).
  const earlier = new Date(Date.now() - 2 * 60 * 60 * 1000);
  for (let index = 0; index < 9; index++) {
    await prisma.domainVerification.create({
      data: { domainId: customers[index % 2].domainId, method: "email", tokenHash: "f".repeat(64), expiresAt: earlier, usedAt: earlier, createdAt: earlier },
    });
  }
  const since = Date.now();
  const tenth = await sendCode(customers[2].client, customers[2].domainId, `security@${host}`);
  assert.equal(tenth.notice, "sent", "the tenth code of the day is still sent");
  const eleventh = await sendCode(customers[2].client, customers[2].domainId, `abuse@${host}`);
  assert.equal(eleventh.error, "host-cap");
  await new Promise((resolve) => setTimeout(resolve, 800));
  assert.equal((await inbox({ to: `security@${host}`, since })).length, 1, "the tenth mail left");
  assert.equal((await inbox({ to: `abuse@${host}`, since })).length, 0, "the eleventh did not");
});

test("another account's domain id is useless in a forged request", async () => {
  const owner = await customerWithDomain("owner");
  const intruder = await customerWithDomain("intruder");
  const since = Date.now();

  // The intruder's own pages give a valid form. The forged post swaps in the owner's domain id.
  const step = (name) => domainUrl(intruder.domainId, "email", name);
  const send = await submitForged(intruder.client, step("mailbox"), 'name="email"', { domainId: owner.domainId, email: `security@${owner.host}` });
  assert.equal(send.status, 303);
  assert.match(send.location, /error=domain/);
  const verify = await submitForged(intruder.client, step("code"), 'name="code"', { domainId: owner.domainId, method: "email", code: "12345678" });
  assert.match(verify.location, /error=domain/);

  assert.deepEqual(await codeRows(owner.domainId), [], "nothing was created on the owner's domain");
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.equal((await inbox({ to: `security@${owner.host}`, since })).length, 0);

  // And the owner's domain does not show up on the intruder's page at all.
  const peek = await domainPage(intruder.client, owner.domainId, "email");
  assert.ok(!peek.html.includes(owner.host));
});

test("a double submit mails once and keeps the code that is on its way", async () => {
  const customer = await customerWithDomain("double");
  const since = Date.now();
  const mailbox = `security@${customer.host}`;
  const first = await sendCode(customer.client, customer.domainId, mailbox);
  const second = await sendCode(customer.client, customer.domainId, mailbox);
  assert.equal(first.notice, "sent");
  assert.equal(second.notice, "sent", "the second submit is answered like the first");
  await new Promise((resolve) => setTimeout(resolve, 800));
  const mails = await inbox({ to: mailbox, since });
  assert.equal(mails.length, 1, "one mail");
  assert.equal((await codeRows(customer.domainId)).length, 1, "one code");
  // The code from that one mail still works: the second submit did not replace it.
  assert.equal((await enterCode(customer.client, customer.domainId, codeFromMail(mails[0]))).notice, "verified");
});

test("two submits in the same instant mail once", async () => {
  const customer = await customerWithDomain("double");
  const since = Date.now();
  const mailbox = `hostmaster@${customer.host}`;
  const results = await Promise.all([sendCode(customer.client, customer.domainId, mailbox), sendCode(customer.client, customer.domainId, mailbox)]);
  for (const result of results) assert.equal(result.notice, "sent", JSON.stringify(result));
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal((await inbox({ to: mailbox, since })).length, 1, "one mail");
  assert.equal((await codeRows(customer.domainId)).length, 1, "one code");
});

test("asking another mailbox right away is a new request, not a double submit", async () => {
  const customer = await customerWithDomain("double");
  const since = Date.now();
  assert.equal((await sendCode(customer.client, customer.domainId, `admin@${customer.host}`)).notice, "sent");
  assert.equal((await sendCode(customer.client, customer.domainId, `webmaster@${customer.host}`)).notice, "sent");
  await new Promise((resolve) => setTimeout(resolve, 800));
  assert.equal((await inbox({ to: `admin@${customer.host}`, since })).length, 1);
  assert.equal((await inbox({ to: `webmaster@${customer.host}`, since })).length, 1);
  assert.equal((await codeRows(customer.domainId)).length, 2);
});

test("a mailbox we may not mail is refused with a reason, and no code is left open", async () => {
  const customer = await customerWithDomain("supp");
  const mailbox = `postmaster@${customer.host}`;
  await prisma.emailSuppression.create({ data: { email: mailbox, reason: "bounced", source: "test" } });
  const since = Date.now();

  const refused = await sendCode(customer.client, customer.domainId, mailbox);
  assert.equal(refused.status, 303);
  assert.equal(refused.error, "mailbox-suppressed");
  await new Promise((resolve) => setTimeout(resolve, 800));
  assert.equal((await inbox({ to: mailbox, since })).length, 0, "nothing was mailed");
  assert.equal((await codeRows(customer.domainId)).filter((row) => !row.usedAt).length, 0, "no code is waiting for a mail that never left");

  const page = await (await customer.client.get(`/domains?domain=${customer.domainId}&method=email&error=mailbox-suppressed`)).text();
  assert.match(page, /We cannot mail that mailbox/);

  // Another role mailbox of the same host works.
  assert.equal((await sendCode(customer.client, customer.domainId, `admin@${customer.host}`)).notice, "sent");
});

test("a mail-provider domain is not offered the role mailbox, and a request that gets through anyway is refused (PORTAL-QA D23)", async () => {
  const customer = await signedInCustomer(uniqueEmail("provider"));
  // At a mail provider anybody can open admin@, so the method proves nothing there. No code is ever
  // made for such a host, which is why a real provider name can be used here without a unique host.
  const provider = await addDomain(customer.client, "gmail.com");
  assert.equal(provider.notice, "added", JSON.stringify(provider));
  const tab = await domainPage(customer.client, provider.domain, "email");
  assert.match(tab.html, /data-mailbox-off="provider"/);
  assert.match(
    pageText(tab.html),
    /The role mailbox is not available for this domain\. It belongs to a mail provider, where a mailbox such as admin@ can be anybody's\. Use a DNS record, a file on the site, a meta tag or a signed authorization\./,
  );
  assert.ok(!tab.html.includes('name="email"') && !tab.html.includes('name="code"'), "no form invites a request");
  assert.ok((await domainPage(customer.client, provider.domain, "dns")).html.includes("_hackmywebsite.gmail.com"), "the other methods are offered");

  // The forms of another domain in the same account, pointed at the provider domain.
  const own = await addDomain(customer.client, uniqueHost("provider"));
  const ownStep = (name) => domainUrl(own.domain, "email", name);
  const since = Date.now();
  const sent = outcome(await submitForged(customer.client, ownStep("mailbox"), 'name="email"', { domainId: provider.domain, email: "admin@gmail.com" }));
  assert.equal(sent.error, "mailbox-provider");
  const entered = outcome(await submitForged(customer.client, ownStep("code"), 'name="code"', { domainId: provider.domain, method: "email", code: "12345678" }));
  assert.equal(entered.error, "mailbox-provider");
  assert.deepEqual(await codeRows(provider.domain), [], "no code was made");
  await pause(800);
  assert.equal((await inbox({ to: "admin@gmail.com", since })).length, 0, "nothing was mailed");

  const flash = await (await getPage(customer.client, `/domains?domain=${provider.domain}&method=email&error=mailbox-provider`)).text();
  assert.match(flash, /data-flash="error"/);
  assert.match(pageText(flash), /The role mailbox is not available for this domain/);

  // The regional forms of the large providers count too.
  const regional = await addDomain(customer.client, "hotmail.fr");
  assert.match((await domainPage(customer.client, regional.domain, "email")).html, /data-mailbox-off="provider"/);
});

test("ten wrong codes for a host pause mailbox codes for 15 minutes in every account, and forms that were still open get nowhere (S4)", async () => {
  const host = uniqueHost("pause");
  const a = await signedInCustomer(uniqueEmail("pause"));
  const b = await signedInCustomer(uniqueEmail("pause"));
  const domainA = (await addDomain(a.client, host)).domain;
  const domainB = (await addDomain(b.client, host)).domain;

  // Another account has a code on its way for the same host, and its page still open.
  const sinceB = Date.now();
  assert.equal((await sendCode(b.client, domainB, `admin@${host}`)).notice, "sent");
  const codeB = codeFromMail(await waitForMail({ to: `admin@${host}`, since: sinceB }));
  const tabB = domainUrl(domainB, "email");
  const staleCodeFormB = await captureForm(b.client, domainUrl(domainB, "email", "code"), 'name="code"');
  const staleSendFormB = await captureForm(b.client, domainUrl(domainB, "email", "mailbox"), 'name="email"');

  // Nine wrong codes for this host were entered earlier today (arranged directly). The tenth comes through the page.
  for (let index = 0; index < 9; index++) {
    await prisma.auditLog.create({
      data: { actor: `customer:${a.email}`, action: "domain.code.wrong", target: `host:${host}`, userId: a.user.id, meta: { hostname: host, domainId: domainA }, createdAt: new Date(Date.now() - (index + 1) * HOUR) },
    });
  }
  const sinceA = Date.now();
  assert.equal((await sendCode(a.client, domainA, `security@${host}`)).notice, "sent");
  const codeA = codeFromMail(await waitForMail({ to: `security@${host}`, since: sinceA }));
  const tabA = domainUrl(domainA, "email");
  const staleSendFormA = await captureForm(a.client, domainUrl(domainA, "email", "mailbox"), 'name="email"');
  assert.equal((await enterCode(a.client, domainA, otherCode(codeA))).error, "code-wrong-paused", "the tenth wrong code of the day pauses mailbox codes");

  // The pause is recorded once, by the system, with who entered the tenth wrong code. It lasts 15 minutes, not seven days.
  const pauses = await prisma.auditLog.findMany({ where: { action: "domain.mailbox.pause", target: `host:${host}` } });
  assert.equal(pauses.length, 1);
  const [paused] = pauses;
  assert.equal(paused.actor, "system");
  assert.equal(paused.userId, a.user.id);
  assert.equal(paused.ip, a.client.ip);
  assert.deepEqual(
    { hostname: paused.meta.hostname, domainId: paused.meta.domainId, wrongTries: paused.meta.wrongTries, minutes: paused.meta.minutes, long: paused.meta.long },
    { hostname: host, domainId: domainA, wrongTries: 10, minutes: 15, long: false },
  );
  const minutes = (Date.parse(paused.meta.until) - paused.createdAt.getTime()) / 60_000;
  assert.ok(Math.abs(minutes - 15) < 0.1, `15 minutes (got ${minutes})`);
  assert.equal(await prisma.auditLog.count({ where: { action: "domain.mailbox.lockout", target: { in: [`domain:${domainA}`, `domain:${domainB}`] } } }), 0, "no seven-day switch-off");

  // The customer reads it on the page, and no form invites a try that cannot work.
  const page = await domainPage(a.client, domainA, "email");
  assert.match(page.html, /data-mailbox-off="paused"/);
  assert.match(pageText(page.html), /Mailbox codes are paused until \d\d:\d\d UTC\. Verify with DNS, a file or a meta tag instead\./);
  assert.ok(!page.html.includes('name="email"') && !page.html.includes('name="code"'));

  // Forms that were still on screen: no code for this account, nor for the other one.
  const sincePause = Date.now();
  assert.equal((await staleSendFormA({ email: `webmaster@${host}` })).error, "mailbox-paused");
  assert.equal((await staleSendFormB({ email: `hostmaster@${host}` })).error, "mailbox-paused");
  const sendMessage = pageText(await (await getPage(a.client, `${tabA}&error=mailbox-paused`)).text());
  assert.match(sendMessage, /No code was sent: mailbox codes for this domain are paused\./);

  // The other account's open code is not checked during the pause, and nothing is spent on it.
  const entered = await staleCodeFormB({ code: codeB });
  assert.equal(entered.error, "code-paused");
  const [rowB] = await codeRows(domainB);
  assert.equal(rowB.attempts, 0);
  assert.equal(rowB.usedAt, null);
  assert.equal((await domainRow(domainB)).status, "PENDING");
  const codeMessage = pageText(await (await getPage(b.client, `${tabB}&error=code-paused`)).text());
  assert.match(codeMessage, /That code was not checked: mailbox codes for this domain are paused\./);
  await pause(800);
  assert.equal((await inbox({ to: `webmaster@${host}`, since: sincePause })).length, 0, "nothing was mailed");
  assert.equal((await inbox({ to: `hostmaster@${host}`, since: sincePause })).length, 0, "nothing was mailed");

  // Staff see the host in the list and on the record of every account's domain, with the wrong codes on its trail.
  const admin = await adminClient();
  const overview = await (await getPage(admin, "/admin/verifications")).text();
  const row = overview.match(new RegExp(`<tr[^>]*data-mailbox-guard="${escape(host)}"[\\s\\S]*?</tr>`))?.[0];
  assert.ok(row, "the host is in the list");
  assert.match(pageText(row), /Paused .* pause 1 within 24 hours/);
  const record = pageText(await (await getPage(admin, `/admin/verifications?domain=${domainB}`)).text());
  assert.match(record, /Paused until .+ UTC, pause 1 within 24 hours\. No code is sent or accepted for /);
  assert.ok(record.includes("domain.code.wrong") && record.includes("domain.mailbox.pause"), "the wrong codes and the pause are on the trail of the other account's record");

  // 15 minutes later the role mailbox is offered again, and the other account's code, kept unspent, works.
  await prisma.auditLog.update({ where: { id: paused.id }, data: { meta: { ...paused.meta, until: new Date(Date.now() - 1000).toISOString() } } });
  const later = await domainPage(a.client, domainA, "email");
  assert.ok(!/data-mailbox-off/.test(later.html), "no longer paused");
  assert.equal((await staleCodeFormB({ code: codeB })).notice, "verified");
  assert.equal((await sendCode(a.client, domainA, `postmaster@${host}`)).notice, "sent");
});

test("a host on a private address gets no code, and a code is not accepted once the host points there (D5)", { skip: needsNetwork() }, async () => {
  const customer = await customerWithDomain("mail-private");
  const since = Date.now();
  await dns.set(customer.host, "A", ["10.0.0.5"]);
  const refused = await sendCode(customer.client, customer.domainId, `security@${customer.host}`);
  assert.equal(refused.error, "private");
  assert.deepEqual(await codeRows(customer.domainId), [], "no code was made");
  const message = pageText(await (await getPage(customer.client, `/domains?domain=${customer.domainId}&method=email&error=private`)).text());
  assert.match(message, /This host points at a private or reserved address\. Only sites on a public address can be verified and tested\./);

  // Public again: the code goes out. Then the www form moves to a private address before the code is entered.
  await dns.remove(customer.host);
  const { code } = await requestCode(customer);
  await dns.set(`www.${customer.host}`, "AAAA", ["fd00::5"]);
  assert.equal((await enterCode(customer.client, customer.domainId, code)).error, "private");
  const [row] = await codeRows(customer.domainId);
  assert.equal(row.attempts, 0, "the try is not counted");
  assert.equal(row.usedAt, null, "the code stays open");
  assert.equal((await domainRow(customer.domainId)).status, "PENDING");
  await pause(800);
  assert.equal((await inbox({ to: `security@${customer.host}`, since })).length, 1, "only the code sent while the host was public");

  await dns.remove(`www.${customer.host}`);
  assert.equal((await enterCode(customer.client, customer.domainId, code)).notice, "verified");
  const proof = await prisma.ownershipProof.findFirstOrThrow({ where: { domainId: customer.domainId } });
  assert.deepEqual(proof.evidence.addresses, { host: [], www: [] }, "where the host pointed is part of the record");
});

test("a code entered in the same instant as a new one is requested: both are answered, in one order or the other", async () => {
  for (let round = 0; round < 3; round++) {
    const customer = await customerWithDomain("order");
    const since = Date.now();
    assert.equal((await sendCode(customer.client, customer.domainId, `security@${customer.host}`)).notice, "sent");
    const code = codeFromMail(await waitForMail({ to: `security@${customer.host}`, since }));

    const [entered, again] = await Promise.all([
      enterCode(customer.client, customer.domainId, code),
      sendCode(customer.client, customer.domainId, `admin@${customer.host}`),
    ]);
    assert.equal(entered.status, 303, `never an error page: ${JSON.stringify(entered)}`);
    assert.equal(again.status, 303, `never an error page: ${JSON.stringify(again)}`);
    assert.equal(again.notice, "sent", JSON.stringify(again));

    const row = await domainRow(customer.domainId);
    if (entered.notice === "verified") {
      assert.equal(row.status, "VERIFIED", "the code was entered first");
    } else {
      assert.equal(entered.error, "no-code", "the new code replaced the old one first");
      assert.equal(row.status, "PENDING");
    }
    assert.equal((await codeRows(customer.domainId)).filter((code_) => !code_.usedAt).length, 1, "one code is open: the new one");
  }
});
