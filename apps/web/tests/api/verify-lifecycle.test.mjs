// What happens to a verification over time: expiry and the reminder (D3), the
// run-start re-check (D4), and withdrawal by staff. The re-check is exercised
// through the staff button "Re-check now", which calls the same recheckOwnership()
// a run start calls.

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { uniqueEmail, uniqueHost } from "../support/factories.mjs";
import { Client, waitForApp } from "../support/http.mjs";
import { runJob } from "../support/jobs.mjs";
import { inbox, waitForMail } from "../support/mail.mjs";
import {
  TXT_LABEL,
  addDomain,
  adminAction,
  adminClient,
  checkNow,
  codeFromMail,
  dns,
  domainPage,
  enterCode,
  networkReady,
  pageText,
  publishFile,
  publishTxt,
  publishValueFor,
  readPublishValue,
  recheckAsStaff,
  removeDomain,
  removeTxt,
  sendCode,
  signedInCustomer,
  site,
  verifiedDomainFixture,
  WELL_KNOWN,
} from "../support/verify.mjs";

const DAY = 24 * 60 * 60 * 1000;

await waitForApp();
const network = await networkReady();
const needsNetwork = () => (network.ready ? false : `skipped: ${network.reason}`);

let admin;

before(async () => {
  admin = await adminClient();
});

after(async () => {
  await disconnect();
});

const domainRow = (id) => prisma.domain.findUniqueOrThrow({ where: { id } });
const auditRows = (domainId, action) => prisma.auditLog.findMany({ where: { target: `domain:${domainId}`, action }, orderBy: { createdAt: "asc" } });
const mailsTo = async (to, since, subject) => (await inbox({ to, since })).filter((message) => !subject || message.subject.includes(subject));
const settle = () => new Promise((resolve) => setTimeout(resolve, 800));

// ----------------------------------------------------------------- expiry

describe("expiry (D3)", () => {
  test("the job marks a lapsed verification EXPIRED once and tells the customer", async () => {
    const customer = await signedInCustomer(uniqueEmail("exp"));
    const host = uniqueHost("exp");
    const { domain } = await verifiedDomainFixture(customer.user, host, { expiresInDays: -1, verifiedDaysAgo: 91 });
    const since = Date.now();

    const first = await runJob("verification");
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.ok(first.body.result.expired >= 1);
    assert.equal((await domainRow(domain.id)).status, "EXPIRED");

    const mail = await waitForMail({ to: customer.email, subject: `Verification of ${host} has expired`, since });
    assert.match(mail.text, /valid for 90 days/);
    assert.match(mail.text, new RegExp(`/domains\\?domain=${domain.id}`), "the mail links to the page where it can be verified again");
    const notification = await prisma.notification.findFirst({ where: { userId: customer.user.id, kind: "verification_expired" } });
    assert.ok(notification);
    assert.equal(notification.href, `/domains?domain=${domain.id}`);
    const [audit] = await auditRows(domain.id, "domain.expire");
    assert.equal(audit.actor, "system");

    // A second run finds nothing to do for this domain.
    await runJob("verification");
    await settle();
    assert.equal((await mailsTo(customer.email, since, "has expired")).length, 1, "one mail, not two");
    assert.equal((await auditRows(domain.id, "domain.expire")).length, 1);
  });

  test("the customer is reminded once, seven days before the date", async () => {
    const customer = await signedInCustomer(uniqueEmail("rem"));
    const soonHost = uniqueHost("soon");
    const laterHost = uniqueHost("later");
    const soon = await verifiedDomainFixture(customer.user, soonHost, { expiresInDays: 5 });
    const later = await verifiedDomainFixture(customer.user, laterHost, { expiresInDays: 20 });
    const since = Date.now();

    const run = await runJob("verification");
    assert.ok(run.body.result.reminded >= 1);
    const mail = await waitForMail({ to: customer.email, subject: `Verification of ${soonHost} expires in 5 days`, since });
    assert.match(mail.text, /cannot start until you verify it again/);
    const notification = await prisma.notification.findFirst({ where: { userId: customer.user.id, kind: "verification_expiring" } });
    assert.match(notification.title, new RegExp(`${soonHost.replaceAll(".", "\\.")} expires in 5 days`));
    assert.equal((await domainRow(soon.domain.id)).status, "VERIFIED", "a reminder changes nothing");

    await runJob("verification");
    await runJob("verification");
    await settle();
    assert.equal((await mailsTo(customer.email, since, soonHost)).length, 1, "reminded once");
    assert.equal((await mailsTo(customer.email, since, laterHost)).length, 0, "20 days ahead is too early for a reminder");
    assert.equal((await domainRow(later.domain.id)).status, "VERIFIED");
  });

  test("two job runs at the same time expire and remind exactly once", async () => {
    const customer = await signedInCustomer(uniqueEmail("race"));
    const lapsedHost = uniqueHost("race");
    const soonHost = uniqueHost("race");
    const lapsed = await verifiedDomainFixture(customer.user, lapsedHost, { expiresInDays: -2, verifiedDaysAgo: 92 });
    const soon = await verifiedDomainFixture(customer.user, soonHost, { expiresInDays: 3 });
    const since = Date.now();
    // The HTTP endpoint refuses a second run while one is busy (409), which is itself the guard.
    const runs = await Promise.all([runJob("verification"), runJob("verification"), runJob("verification")]);
    assert.ok(runs.some((run) => run.status === 200));
    assert.ok(runs.every((run) => [200, 409].includes(run.status)), JSON.stringify(runs.map((run) => run.status)));
    await runJob("verification");
    // Notices are mailed in the background: wait until both have arrived before counting.
    await waitForMail({ to: customer.email, subject: lapsedHost, since });
    await waitForMail({ to: customer.email, subject: soonHost, since });
    await settle();
    assert.equal((await auditRows(lapsed.domain.id, "domain.expire")).length, 1);
    assert.equal((await mailsTo(customer.email, since, lapsedHost)).length, 1);
    assert.equal((await mailsTo(customer.email, since, soonHost)).length, 1);
    assert.equal((await domainRow(soon.domain.id)).status, "VERIFIED");
  });

  test("an expired domain can be verified again from the same page", async () => {
    const customer = await signedInCustomer(uniqueEmail("again"));
    const host = uniqueHost("again");
    const { domain, proof: oldProof } = await verifiedDomainFixture(customer.user, host, { expiresInDays: -3, verifiedDaysAgo: 93 });

    // Before the job runs the page already treats the date as decisive.
    let page = await domainPage(customer.client, domain.id);
    assert.match(page.html, /data-state="expired"/);
    assert.match(page.html, /The verification expired/);
    assert.ok(page.html.includes(`/domains?domain=${domain.id}&amp;method=choose`), "it can be verified again");
    page = await domainPage(customer.client, domain.id, "choose");
    for (const method of ["dns", "file", "meta", "email", "manual"]) assert.ok(page.html.includes(`/domains?domain=${domain.id}&amp;method=${method}`), `${method} is offered again`);
    await runJob("verification");
    page = await domainPage(customer.client, domain.id);
    assert.match(page.html, /data-state="expired"/);

    assert.equal((await domainRow(domain.id)).status, "EXPIRED");

    const since = Date.now();
    assert.equal((await sendCode(customer.client, domain.id, `security@${host}`)).notice, "sent");
    const code = codeFromMail(await waitForMail({ to: `security@${host}`, since }));
    assert.equal((await enterCode(customer.client, domain.id, code)).notice, "verified");

    const fresh = await domainRow(domain.id);
    assert.equal(fresh.status, "VERIFIED");
    assert.ok(fresh.expiresAt.getTime() > Date.now() + 89 * DAY);
    const proofs = await prisma.ownershipProof.findMany({ where: { domainId: domain.id }, orderBy: { verifiedAt: "asc" } });
    assert.equal(proofs.length, 2, "the old proof stays on record next to the new one");
    assert.equal(proofs[0].id, oldProof.id);
    assert.equal(proofs[0].revokedAt, null, "an expired proof is not rewritten");
  });
});

// --------------------------------------------------------------- re-check

describe("re-check at run start (D4)", () => {
  test("a role-mailbox proof passes on status and date; only the host's address is looked up (D5)", async () => {
    const customer = await signedInCustomer(uniqueEmail("chk"));
    const host = uniqueHost("chk");
    const { domain, proof } = await verifiedDomainFixture(customer.user, host, { method: "email" });
    const result = await recheckAsStaff(admin, domain.id);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.live, false);
    assert.equal(result.proofId, proof.id);
    assert.ok(Date.parse(result.checkedAt) > Date.now() - 60_000);
    if (network.ready) {
      // The host is resolved for the private-address rule (a host without any address passes),
      // but the TXT name of the DNS method is never asked for a mailbox proof.
      assert.deepEqual(await dns.queries(`${TXT_LABEL}.${host}`), [], "no TXT lookup for a mailbox proof");
    }
    const [audit] = await auditRows(domain.id, "domain.recheck");
    assert.equal(audit.actor, `admin:${TEST.adminEmail}`);
  });

  test("a role-mailbox proof for a host that now points at a private address fails (D5)", { skip: needsNetwork() }, async () => {
    const customer = await signedInCustomer(uniqueEmail("chk"));
    const host = uniqueHost("chk");
    const { domain } = await verifiedDomainFixture(customer.user, host, { method: "email" });
    await dns.set(host, "A", ["10.0.0.5"]);
    const result = await recheckAsStaff(admin, domain.id);
    assert.deepEqual({ ok: result.ok, transient: result.transient, reason: result.reason }, { ok: false, transient: false, reason: "private-address" });
  });

  test("a signed-authorization proof passes the same way", async () => {
    const customer = await signedInCustomer(uniqueEmail("chk"));
    const { domain } = await verifiedDomainFixture(customer.user, uniqueHost("chk"), { method: "manual" });
    const result = await recheckAsStaff(admin, domain.id);
    assert.deepEqual({ ok: result.ok, live: result.live }, { ok: true, live: false });
  });

  test("expired, revoked and never-verified domains are definite failures", async () => {
    const customer = await signedInCustomer(uniqueEmail("chk"));

    const expired = await verifiedDomainFixture(customer.user, uniqueHost("chk"), { expiresInDays: -1, verifiedDaysAgo: 91 });
    let result = await recheckAsStaff(admin, expired.domain.id);
    assert.deepEqual({ ok: result.ok, transient: result.transient, reason: result.reason }, { ok: false, transient: false, reason: "expired" });
    assert.equal((await domainRow(expired.domain.id)).status, "VERIFIED", "the re-check itself changes nothing");

    const revoked = await verifiedDomainFixture(customer.user, uniqueHost("chk"));
    await prisma.domain.update({ where: { id: revoked.domain.id }, data: { status: "REVOKED" } });
    result = await recheckAsStaff(admin, revoked.domain.id);
    assert.deepEqual({ ok: result.ok, transient: result.transient, reason: result.reason }, { ok: false, transient: false, reason: "revoked" });

    const pending = await addDomain(customer.client, uniqueHost("chk"));
    result = await recheckAsStaff(admin, pending.domain);
    assert.deepEqual({ ok: result.ok, transient: result.transient, reason: result.reason }, { ok: false, transient: false, reason: "not-verified" });
  });

  test("a DNS proof is looked up again: present passes, removed fails, a broken lookup decides nothing", { skip: needsNetwork() }, async () => {
    const customer = await signedInCustomer(uniqueEmail("live"));
    const host = uniqueHost("live");
    const added = await addDomain(customer.client, host);
    const value = await readPublishValue(customer.client, added.domain);
    await publishTxt(host, [value]);
    assert.equal((await checkNow(customer.client, added.domain, "dns")).notice, "verified");
    const proof = await prisma.ownershipProof.findFirstOrThrow({ where: { domainId: added.domain } });

    let result = await recheckAsStaff(admin, added.domain);
    assert.deepEqual({ ok: result.ok, live: result.live, proofId: result.proofId }, { ok: true, live: true, proofId: proof.id });

    await dns.fail(`${TXT_LABEL}.${host}`, "servfail", 2);
    result = await recheckAsStaff(admin, added.domain);
    assert.deepEqual({ ok: result.ok, transient: result.transient, reason: result.reason }, { ok: false, transient: true, reason: "lookup-failed" });

    await removeTxt(host);
    result = await recheckAsStaff(admin, added.domain);
    assert.deepEqual({ ok: result.ok, transient: result.transient, reason: result.reason }, { ok: false, transient: false, reason: "proof-missing" });
    assert.match(result.detail, /no TXT record/i);
    assert.equal((await domainRow(added.domain)).status, "VERIFIED", "the re-check reports, the caller decides");

    await publishTxt(host, [value]);
    result = await recheckAsStaff(admin, added.domain);
    assert.equal(result.ok, true, "putting the record back is enough");
  });

  test("a file proof is fetched again, and a host that moved to a private address fails", { skip: needsNetwork() }, async () => {
    const customer = await signedInCustomer(uniqueEmail("live"));
    const host = uniqueHost("live");
    const added = await addDomain(customer.client, host);
    const value = await readPublishValue(customer.client, added.domain);
    await publishFile(host, value);
    assert.equal((await checkNow(customer.client, added.domain, "file")).notice, "verified");

    let result = await recheckAsStaff(admin, added.domain);
    assert.deepEqual({ ok: result.ok, live: result.live }, { ok: true, live: true });

    await site.set(host, WELL_KNOWN, { status: 404, body: "gone" });
    result = await recheckAsStaff(admin, added.domain);
    assert.deepEqual({ ok: result.ok, transient: result.transient, reason: result.reason }, { ok: false, transient: false, reason: "proof-missing" });

    await site.set(host, WELL_KNOWN, { status: 503, body: "busy" });
    result = await recheckAsStaff(admin, added.domain);
    assert.deepEqual({ ok: result.ok, transient: result.transient, reason: result.reason }, { ok: false, transient: true, reason: "lookup-failed" });

    await site.set(host, WELL_KNOWN, { body: value });
    await dns.set(host, "A", ["10.0.0.5"]);
    result = await recheckAsStaff(admin, added.domain);
    // Its own reason, so the customer is told about the address and not asked to put the file back.
    assert.deepEqual({ ok: result.ok, transient: result.transient, reason: result.reason }, { ok: false, transient: false, reason: "private-address" });
  });

  test("a fixture with method dns passes only when its value is really published", { skip: needsNetwork() }, async () => {
    const customer = await signedInCustomer(uniqueEmail("fix"));
    const host = uniqueHost("fix");
    const { domain } = await verifiedDomainFixture(customer.user, host, { method: "dns" });
    let result = await recheckAsStaff(admin, domain.id);
    assert.equal(result.reason, "proof-missing");
    await publishTxt(host, [publishValueFor(domain)]);
    result = await recheckAsStaff(admin, domain.id);
    assert.deepEqual({ ok: result.ok, live: result.live }, { ok: true, live: true });
  });
});

// ---------------------------------------------------------------- revoke

describe("withdrawal by staff", () => {
  test("a withdrawal needs a reason, revokes the proof, changes the publish value and tells the customer", async () => {
    const customer = await signedInCustomer(uniqueEmail("rev"));
    const host = uniqueHost("rev");
    const { domain, proof } = await verifiedDomainFixture(customer.user, host);
    const valueBefore = publishValueFor(domain);
    const page = `/admin/verifications?domain=${domain.id}`;
    const since = Date.now();

    const noReason = await adminAction(admin, page, 'name="reason"', { reason: "  " });
    assert.equal(noReason.error, "reason");
    assert.equal((await domainRow(domain.id)).status, "VERIFIED");

    const reason = "The site owner told us this account may not order tests.";
    const done = await adminAction(admin, page, 'name="reason"', { reason });
    assert.equal(done.status, 303);
    assert.equal(done.done, "revoked");

    const after = await domainRow(domain.id);
    assert.equal(after.status, "REVOKED");
    assert.equal(after.verificationVersion, domain.verificationVersion + 1);
    assert.notEqual(publishValueFor(after), valueBefore, "a record that is still in place no longer verifies");

    const revoked = await prisma.ownershipProof.findUniqueOrThrow({ where: { id: proof.id } });
    assert.ok(revoked.revokedAt, "the proof is marked, not deleted");
    assert.equal(revoked.revokedBy, `admin:${TEST.adminEmail}`);
    assert.equal(revoked.revokedReason, reason);
    assert.deepEqual(revoked.evidence, proof.evidence, "the evidence itself is untouched");

    const [audit] = await auditRows(domain.id, "domain.revoke");
    assert.equal(audit.actor, `admin:${TEST.adminEmail}`);
    assert.equal(audit.meta.reason, reason);
    assert.deepEqual(audit.meta.proofIds, [proof.id]);

    const mail = await waitForMail({ to: customer.email, subject: `Verification of ${host} was withdrawn`, since });
    assert.ok(mail.text.includes(reason));
    const result = await recheckAsStaff(admin, domain.id);
    assert.equal(result.reason, "revoked");

    // There is nothing left to withdraw.
    const adminPage = await (await admin.get(page)).text();
    assert.match(adminPage, /Only a verified domain can be withdrawn/);
    assert.ok(!adminPage.includes('name="reason"'));

    // The customer sees it and can verify again from the same page (D3).
    const customerPage = await domainPage(customer.client, domain.id);
    assert.match(customerPage.html, /data-state="revoked"/);
    assert.ok(customerPage.html.includes("The site owner told us this account may not order tests."));
    const sentAt = Date.now();
    assert.equal((await sendCode(customer.client, domain.id, `security@${host}`)).notice, "sent");
    const code = codeFromMail(await waitForMail({ to: `security@${host}`, since: sentAt }));
    assert.equal((await enterCode(customer.client, domain.id, code)).notice, "verified");
    assert.equal((await domainRow(domain.id)).status, "VERIFIED");
    assert.equal(await prisma.ownershipProof.count({ where: { domainId: domain.id } }), 2);
  });

  test("after a withdrawal the old DNS record no longer verifies, the new value does", { skip: needsNetwork() }, async () => {
    const customer = await signedInCustomer(uniqueEmail("rev"));
    const host = uniqueHost("rev");
    const added = await addDomain(customer.client, host);
    const oldValue = await readPublishValue(customer.client, added.domain);
    await publishTxt(host, [oldValue]);
    assert.equal((await checkNow(customer.client, added.domain, "dns")).notice, "verified");

    const done = await adminAction(admin, `/admin/verifications?domain=${added.domain}`, 'name="reason"', { reason: "Abuse notice: the record owner denies authorization." });
    assert.equal(done.done, "revoked");

    assert.equal((await checkNow(customer.client, added.domain, "dns")).error, "dns-mismatch", "the stale record is not enough");
    const newValue = await readPublishValue(customer.client, added.domain);
    assert.notEqual(newValue, oldValue);
    await publishTxt(host, [newValue]);
    assert.equal((await checkNow(customer.client, added.domain, "dns")).notice, "verified");
  });
});

// ----------------------------------------------------------- admin access

describe("the staff page", () => {
  test("it is closed to signed-out visitors and to customers", async () => {
    const anonymous = new Client();
    const signedOut = await anonymous.fetch("/admin/verifications");
    assert.ok([302, 303, 307].includes(signedOut.status), `signed out: ${signedOut.status}`);
    assert.match(signedOut.headers.get("location") || "", /\/login/);

    const customer = await signedInCustomer(uniqueEmail("nope"));
    const asCustomer = await customer.client.fetch("/admin/verifications");
    assert.equal(asCustomer.status, 404);
    const body = await asCustomer.text();
    assert.ok(!/Ownership proofs behind every run/.test(body));
  });

  test("it shows the proof record: method, account, address, evidence and the audit trail", async () => {
    const customer = await signedInCustomer(uniqueEmail("rec"));
    const host = uniqueHost("rec");
    const added = await addDomain(customer.client, host);
    const since = Date.now();
    await sendCode(customer.client, added.domain, `security@${host}`);
    const code = codeFromMail(await waitForMail({ to: `security@${host}`, since }));
    await enterCode(customer.client, added.domain, code);
    const proof = await prisma.ownershipProof.findFirstOrThrow({ where: { domainId: added.domain } });

    const search = await (await admin.get(`/admin/verifications?q=${encodeURIComponent(host)}`)).text();
    assert.ok(search.includes(host), "found by hostname");
    assert.ok(search.includes(customer.email));

    const record = await (await admin.get(`/admin/verifications?domain=${added.domain}`)).text();
    for (const expected of [proof.id, proof.evidenceHash, customer.email, customer.client.ip, `security@${host}`, "domain.verify", "domain.code.send", "Role mailbox"]) {
      assert.ok(record.includes(expected), `the record shows ${expected}`);
    }
    assert.ok(!new RegExp(`(?<![0-9A-Za-z])${code}(?![0-9A-Za-z])`).test(record), "the code is not part of the record");
  });

  test("it shows which other accounts hold a valid proof for the same host, until they remove theirs (PORTAL-QA D19)", async () => {
    // A name that sorts before every other test host, so the overview's list of shared hosts always reaches it.
    const host = uniqueHost("0shared");
    const a = await signedInCustomer(uniqueEmail("shared"));
    const b = await signedInCustomer(uniqueEmail("shared"));
    const c = await signedInCustomer(uniqueEmail("shared"));
    const { domain: domainA } = await verifiedDomainFixture(a.user, host, { method: "email" });
    const { domain: domainB } = await verifiedDomainFixture(b.user, host, { method: "dns" });
    // A proof that has lapsed does not count.
    await verifiedDomainFixture(c.user, host, { expiresInDays: -1, verifiedDaysAgo: 91 });

    const alsoHeldBy = async (domainId) => {
      const html = await (await admin.get(`/admin/verifications?domain=${domainId}`)).text();
      const note = html.match(/<p data-testid="also-held-by"[^>]*>([\s\S]*?)<\/p>/)?.[1];
      return note === undefined ? null : pageText(note).trim();
    };
    assert.equal(await alsoHeldBy(domainA.id), `Also verified by another account: ${b.email} (DNS record).`);
    assert.equal(await alsoHeldBy(domainB.id), `Also verified by another account: ${a.email} (Role mailbox).`);

    const sharedRows = async () => {
      const html = await (await admin.get("/admin/verifications")).text();
      const escaped = host.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return [...html.matchAll(new RegExp(`<tr[^>]*data-shared-host="${escaped}"[\\s\\S]*?</tr>`, "g"))].map((match) => pageText(match[0]));
    };
    const rows = await sharedRows();
    assert.equal(rows.length, 2, "one row per account that holds a valid proof");
    assert.ok(rows.some((row) => row.includes(a.email) && row.includes("Role mailbox")));
    assert.ok(rows.some((row) => row.includes(b.email) && row.includes("DNS record")));
    assert.ok(!rows.some((row) => row.includes(c.email)), "the lapsed proof is not listed");

    // B gives its verification up by removing the domain: nobody else holds the host now.
    assert.equal((await removeDomain(b.client, domainB.id)).notice, "removed");
    assert.equal(await alsoHeldBy(domainA.id), null);
    assert.deepEqual(await sharedRows(), []);
  });
});
