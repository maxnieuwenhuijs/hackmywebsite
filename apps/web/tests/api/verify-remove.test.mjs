// Removing a domain from the account (docs/PORTAL-QA.md D18): the panel asks first, an open assessment
// blocks it with a plain message, nothing that was recorded is deleted, the place in
// the account is freed, and the same host can be added and verified again.
//
// No run is ever claimed here. The run that blocks a removal is parked for a domain whose
// proof has lapsed, so no sweep puts it in the queue, and it is closed again by this file.

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { disconnect, prisma } from "../support/db.mjs";
import { uniqueEmail, uniqueHost } from "../support/factories.mjs";
import { Client, waitForApp } from "../support/http.mjs";
import { waitForMail } from "../support/mail.mjs";
import {
  REMOVE_FORM,
  addDomain,
  adminClient,
  captureForm,
  checkNow,
  closeRunFixtures,
  codeFromMail,
  domainPage,
  enterCode,
  finishedRunFixture,
  getPage,
  networkReady,
  openRunFixture,
  outcome,
  pageText,
  publishTxt,
  publishValueFor,
  readPublishValue,
  recheckAsStaff,
  removeDomain,
  removePage,
  sendCode,
  signedInCustomer,
  submitForged,
  uploadAuthorization,
  verifiedDomainFixture,
} from "../support/verify.mjs";

await waitForApp();
const network = await networkReady();
const needsNetwork = () => (network.ready ? false : `skipped: ${network.reason}`);

let admin;
const opened = [];

before(async () => {
  admin = await adminClient();
});

after(async () => {
  await closeRunFixtures(opened);
  await disconnect();
});

const domainRow = (id) => prisma.domain.findUniqueOrThrow({ where: { id } });
const auditRows = (domainId, action) => prisma.auditLog.findMany({ where: { target: `domain:${domainId}`, action }, orderBy: { createdAt: "asc" } });
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

async function customerWithDomain(prefix = "rm") {
  const customer = await signedInCustomer(uniqueEmail(prefix));
  const host = uniqueHost(prefix);
  const added = await addDomain(customer.client, host);
  assert.equal(added.notice, "added", JSON.stringify(added));
  return { ...customer, host, domainId: added.domain };
}

async function verifyByRoleMailbox({ client, domainId, host }) {
  const since = Date.now();
  const sent = await sendCode(client, domainId, `security@${host}`);
  assert.equal(sent.notice, "sent", JSON.stringify(sent));
  const code = codeFromMail(await waitForMail({ to: `security@${host}`, since }));
  const verified = await enterCode(client, domainId, code);
  assert.equal(verified.notice, "verified", JSON.stringify(verified));
}

// ------------------------------------------------------------- confirmation

describe("the panel asks first", () => {
  test("the domain panel offers a step, only that step has the form, and a post without the confirmation removes nothing", async () => {
    const customer = await customerWithDomain();
    const panel = await domainPage(customer.client, customer.domainId);
    assert.match(pageText(panel.html), /Remove domain/);
    assert.ok(panel.html.includes(`/domains?domain=${customer.domainId}&amp;remove=confirm`), "a link to the confirmation step");
    assert.ok(!panel.html.includes(REMOVE_FORM), "no removal form before the customer asked for it");

    const step = await getPage(customer.client, removePage(customer.domainId));
    const stepHtml = await step.text();
    assert.equal(step.status, 200);
    const text = pageText(stepHtml);
    assert.match(text, new RegExp(`Remove ${escape(customer.host)} from your account\\?`));
    assert.match(text, /We keep the ownership proofs and the authorization records of earlier assessments/);
    assert.match(text, /an account can hold 50 domains/);
    assert.match(text, /Keep the domain/);
    assert.ok(stepHtml.includes(REMOVE_FORM), "the form is on the confirmation step");

    // The same action without its confirm field: the customer lands on the question, nothing changes.
    const unconfirmed = outcome(await submitForged(customer.client, removePage(customer.domainId), REMOVE_FORM, { confirm: "" }));
    assert.equal(unconfirmed.status, 303);
    assert.deepEqual({ domain: unconfirmed.domain, remove: unconfirmed.remove, error: unconfirmed.error }, { domain: customer.domainId, remove: "confirm", error: undefined });
    const row = await domainRow(customer.domainId);
    assert.equal(row.evidence?.removedAt, undefined, "not removed");
    assert.equal((await auditRows(customer.domainId, "domain.remove")).length, 0);
  });
});

// ----------------------------------------------------------------- removal

describe("removing a domain", () => {
  test("it leaves the list, its proofs and authorization records stay, and it is audited", async () => {
    const customer = await customerWithDomain();
    await verifyByRoleMailbox(customer);
    const proof = await prisma.ownershipProof.findFirstOrThrow({ where: { domainId: customer.domainId } });
    const before = await domainRow(customer.domainId);
    const { run, authorization } = await finishedRunFixture(customer.user, before, proof);

    const removed = await removeDomain(customer.client, customer.domainId);
    assert.equal(removed.status, 303);
    assert.equal(removed.path, "/domains");
    assert.equal(removed.notice, "removed");
    assert.equal(removed.domain, undefined, "the customer lands on the list");

    // Gone for the customer: not in the list, no panel behind its old address.
    const list = pageText(await (await getPage(customer.client, "/domains?notice=removed")).text());
    assert.match(list, /Domain removed\. We keep its ownership proofs and the authorization records of earlier assessments\. You can add it again at any time\./);
    assert.ok(!list.includes(customer.host), "the host is not listed any more");
    const old = await domainPage(customer.client, customer.domainId);
    assert.ok(!old.html.includes(customer.host), "no panel for a removed domain");

    // Nothing was deleted. The row is marked, the verification ended, the value to publish changed.
    const after = await domainRow(customer.domainId);
    assert.ok(Date.parse(after.evidence.removedAt) > Date.now() - 60_000);
    assert.equal(after.evidence.removedBy, `customer:${customer.email}`);
    assert.equal(after.evidence.statusBefore, "VERIFIED");
    assert.equal(after.evidence.methodBefore, "email");
    assert.equal(after.status, "PENDING");
    assert.equal(after.expiresAt, null);
    assert.equal(after.verificationVersion, before.verificationVersion + 1);
    assert.notEqual(publishValueFor(after), publishValueFor(before));

    const kept = await prisma.ownershipProof.findUniqueOrThrow({ where: { id: proof.id } });
    assert.ok(kept.revokedAt, "the proof is marked as given up");
    assert.equal(kept.revokedBy, `customer:${customer.email}`);
    assert.equal(kept.revokedReason, "The customer removed the domain from the account.");
    assert.deepEqual(kept.evidence, proof.evidence, "the evidence itself is untouched");
    assert.equal(kept.evidenceHash, proof.evidenceHash);
    assert.deepEqual(await prisma.runAuthorization.findUniqueOrThrow({ where: { id: authorization.id } }), authorization, "the authorization record is untouched");
    assert.equal((await prisma.run.findUniqueOrThrow({ where: { id: run.id } })).domainId, customer.domainId, "the run still points at its domain");

    const [audit, ...more] = await auditRows(customer.domainId, "domain.remove");
    assert.equal(more.length, 0);
    assert.equal(audit.actor, `customer:${customer.email}`);
    assert.equal(audit.userId, customer.user.id);
    assert.equal(audit.ip, customer.client.ip);
    assert.equal(audit.meta.hostname, customer.host);
    assert.equal(audit.meta.statusBefore, "VERIFIED");
    assert.deepEqual(audit.meta.proofIds, [proof.id]);

    // Staff still see everything, marked as removed. A run start finds nothing proven any more.
    const record = await (await getPage(admin, `/admin/verifications?domain=${customer.domainId}`)).text();
    assert.match(record, /data-state="removed"/);
    assert.ok(pageText(record).includes(`Removed from the account by customer:${customer.email}`));
    assert.ok(record.includes(proof.id), "the proof is still on the staff record");
    assert.ok(pageText(record).includes("The customer removed the domain from the account."));
    const recheck = await recheckAsStaff(admin, customer.domainId);
    assert.deepEqual({ ok: recheck.ok, reason: recheck.reason }, { ok: false, reason: "not-verified" });
  });

  test("an open assessment blocks it with a plain message, and once it has ended the domain can go", async () => {
    const customer = await signedInCustomer(uniqueEmail("rm-busy"));
    const host = uniqueHost("rm-busy");
    // The proof has lapsed, so the parked run waits for a reason and no sweep puts it in the queue.
    const { domain } = await verifiedDomainFixture(customer.user, host, { expiresInDays: -1, verifiedDaysAgo: 91 });
    // A tab that showed the confirmation before the assessment was queued.
    const staleForm = await captureForm(customer.client, removePage(domain.id), REMOVE_FORM);
    const run = await openRunFixture(customer.user, domain, { status: "PENDING_VERIFICATION" });
    opened.push(run.id);
    try {
      const step = await getPage(customer.client, removePage(domain.id));
      const stepHtml = await step.text();
      assert.ok(!stepHtml.includes(REMOVE_FORM), "no removal form while an assessment is open");
      assert.match(stepHtml, /data-remove-blocked/);
      assert.match(
        pageText(stepHtml),
        new RegExp(`${escape(host)} cannot be removed while 1 assessment for it is queued, running or waiting for a proof\\. Cancel it or wait until it has finished, then remove the domain\\.`),
      );
      assert.ok(stepHtml.includes(`/assessments/${run.id}`), "with a link to the assessment");

      const refused = await staleForm();
      assert.equal(refused.status, 303);
      assert.equal(refused.error, "in-use");
      assert.equal(refused.domain, domain.id, "the customer stays on the domain");
      const page = pageText(await (await getPage(customer.client, `/domains?domain=${domain.id}&error=in-use`)).text());
      assert.match(page, /This domain has an assessment that is queued, running or waiting\. Cancel it or wait until it has finished, then remove the domain\./);
      assert.equal((await domainRow(domain.id)).evidence.removedAt, undefined, "still in the account");
      assert.equal((await auditRows(domain.id, "domain.remove")).length, 0);
    } finally {
      await closeRunFixtures([run.id]);
    }

    const removed = await removeDomain(customer.client, domain.id);
    assert.equal(removed.notice, "removed", JSON.stringify(removed));
    assert.ok((await domainRow(domain.id)).evidence.removedAt);
  });

  test("an open signed authorization closes with the domain, and is not shown as refused later", async () => {
    const customer = await customerWithDomain("rm-signed");
    assert.equal((await uploadAuthorization(customer.client, customer.domainId)).notice, "submitted");
    const request = await prisma.domainVerification.findFirstOrThrow({ where: { domainId: customer.domainId, method: "manual" } });

    assert.equal((await removeDomain(customer.client, customer.domainId)).notice, "removed");
    const closed = await prisma.domainVerification.findUniqueOrThrow({ where: { id: request.id } });
    assert.ok(closed.usedAt, "the request is closed");
    assert.equal(closed.verifiedAt, null);
    assert.match(closed.lastError, /^closed: /, "closed, not rejected: staff decided nothing");

    const reviewHtml = await (await getPage(admin, `/admin/verifications?request=${request.id}`)).text();
    assert.match(pageText(reviewHtml), /This request was closed without a decision by staff\. Withdrawn when the customer removed the domain from the account\./);
    assert.ok(!reviewHtml.includes('name="channel"'), "nothing left to approve or reject");
    // Only the waiting list links to a request on the overview.
    const list = await (await getPage(admin, "/admin/verifications")).text();
    assert.ok(!list.includes(`request=${request.id}`), "no longer waiting for review");

    // Added again later: the old request is history, not a refusal, and a new upload is offered.
    const again = await addDomain(customer.client, customer.host);
    assert.equal(again.domain, customer.domainId);
    const tab = await domainPage(customer.client, customer.domainId, "manual");
    assert.ok(!tab.html.includes("The last document was not accepted"));
    assert.ok(tab.html.includes('name="document"'), "a new document can be uploaded");
  });
});

// --------------------------------------------------------- limit, add again

describe("after the removal", () => {
  test("the place in the account is free again", async () => {
    const customer = await signedInCustomer(uniqueEmail("rm-limit"));
    // 49 domains already in the account (arranged directly), the fiftieth added through the page.
    await prisma.domain.createMany({ data: Array.from({ length: 49 }, () => ({ userId: customer.user.id, hostname: uniqueHost("rm-limit"), status: "PENDING" })) });
    const fiftieth = await addDomain(customer.client, uniqueHost("rm-limit"));
    assert.equal(fiftieth.notice, "added");

    const next = uniqueHost("rm-limit");
    const refused = await addDomain(customer.client, next);
    assert.equal(refused.error, "limit");
    const message = pageText(await (await getPage(customer.client, "/domains?error=limit")).text());
    assert.match(message, /This account has reached the maximum of 50 domains\. Remove a domain you no longer need to make room\./);

    assert.equal((await removeDomain(customer.client, fiftieth.domain)).notice, "removed");
    const added = await addDomain(customer.client, next);
    assert.equal(added.notice, "added", "removing one domain made room for another");
    assert.equal(await prisma.domain.count({ where: { userId: customer.user.id } }), 51, "the removed row is kept");
  });

  test("the same host can be added again: same record, a new value, verified anew", { skip: needsNetwork() }, async () => {
    const customer = await customerWithDomain("rm-again");
    const oldValue = await readPublishValue(customer.client, customer.domainId);
    await publishTxt(customer.host, [oldValue]);
    assert.equal((await checkNow(customer.client, customer.domainId, "dns")).notice, "verified");
    const firstProof = await prisma.ownershipProof.findFirstOrThrow({ where: { domainId: customer.domainId } });

    assert.equal((await removeDomain(customer.client, customer.domainId)).notice, "removed");
    const again = await addDomain(customer.client, customer.host);
    assert.equal(again.status, 303);
    assert.equal(again.notice, "added");
    assert.equal(again.domain, customer.domainId, "the same record comes back, with its history");
    const row = await domainRow(customer.domainId);
    assert.equal(row.status, "PENDING");
    assert.ok(row.evidence.restoredAt);
    const [addAudit] = (await auditRows(customer.domainId, "domain.add")).slice(-1);
    assert.equal(addAudit.meta.restored, true);

    const panel = await domainPage(customer.client, customer.domainId);
    const text = pageText(panel.html);
    assert.match(panel.html, /data-state="pending"/);
    assert.match(text, /How do you prove it is yours\?/);
    assert.match(text, /Given up on .+, when the domain was removed from your account\./, "the old proof is history, given up by the customer");
    assert.ok(!text.includes("Withdrawn by our staff"));
    const list = pageText(await (await getPage(customer.client, "/domains")).text());
    assert.ok(list.includes(customer.host), "listed again");

    // The record that is still in place belongs to the old value and proves nothing now.
    const newValue = await readPublishValue(customer.client, customer.domainId);
    assert.notEqual(newValue, oldValue);
    assert.equal((await checkNow(customer.client, customer.domainId, "dns")).error, "dns-mismatch");
    await publishTxt(customer.host, [newValue]);
    assert.equal((await checkNow(customer.client, customer.domainId, "dns")).notice, "verified");

    const proofs = await prisma.ownershipProof.findMany({ where: { domainId: customer.domainId }, orderBy: { verifiedAt: "asc" } });
    assert.equal(proofs.length, 2);
    assert.equal(proofs[0].id, firstProof.id);
    assert.equal(proofs[0].revokedBy, `customer:${customer.email}`, "the old proof stays given up");
    assert.equal(proofs[1].revokedAt, null);
  });

  test("a removed domain takes no more actions, and nobody else can remove mine", async () => {
    const owner = await customerWithDomain("rm-owner");
    const second = await addDomain(owner.client, uniqueHost("rm-owner"));
    const intruder = await customerWithDomain("rm-intruder");

    // A forged post from the intruder's own confirmation step, with the owner's domain id.
    const forged = outcome(await submitForged(intruder.client, removePage(intruder.domainId), REMOVE_FORM, { domainId: owner.domainId }));
    assert.equal(forged.error, "domain");
    assert.equal((await domainRow(owner.domainId)).evidence?.removedAt, undefined, "the owner's domain is untouched");
    assert.equal((await domainRow(intruder.domainId)).evidence?.removedAt, undefined, "and so is the intruder's own");

    assert.equal((await removeDomain(owner.client, owner.domainId)).notice, "removed");
    // Forms from the owner's other domain, pointed at the removed one.
    const otherTab = (method) => `/domains?domain=${second.domain}&method=${method}`;
    const send = outcome(await submitForged(owner.client, otherTab("email"), 'name="email"', { domainId: owner.domainId, email: `security@${owner.host}` }));
    assert.equal(send.error, "domain");
    const check = outcome(await submitForged(owner.client, otherTab("dns"), (form) => form.includes('name="method" value="dns"'), { domainId: owner.domainId }));
    assert.equal(check.error, "domain");
    const removeAgain = outcome(await submitForged(owner.client, removePage(second.domain), REMOVE_FORM, { domainId: owner.domainId }));
    assert.equal(removeAgain.error, "domain");
    assert.equal((await uploadAuthorization(owner.client, owner.domainId)).error, "domain");
    assert.equal((await owner.client.fetch(`/api/domains/${owner.domainId}/letter`)).status, 404);
    assert.equal(await prisma.domainVerification.count({ where: { domainId: owner.domainId } }), 0, "nothing was created on the removed domain");
    assert.equal((await auditRows(owner.domainId, "domain.remove")).length, 1);

    // The confirmation step of a removed domain shows nothing to confirm.
    const step = await getPage(owner.client, removePage(owner.domainId));
    const stepHtml = await step.text();
    assert.ok(!stepHtml.includes(REMOVE_FORM) && !stepHtml.includes(owner.host));
  });

  test("staff can still find a removed domain, marked as removed, with nothing left to withdraw", async () => {
    const customer = await customerWithDomain("rm-staff");
    assert.equal((await removeDomain(customer.client, customer.domainId)).notice, "removed");
    const list = await (await getPage(admin, `/admin/verifications?q=${encodeURIComponent(customer.host)}`)).text();
    assert.ok(list.includes(customer.host), "found by hostname");
    assert.match(list, /data-state="removed"/);
    const record = pageText(await (await getPage(admin, `/admin/verifications?domain=${customer.domainId}`)).text());
    assert.match(record, /Only a verified domain can be withdrawn/);
    assert.match(record, /The customer no longer sees this domain\. The proofs, attempts and uploads below are kept\./);
    // Signed out, the removal step is not even shown.
    const signedOut = await new Client().fetch(removePage(customer.domainId));
    assert.ok([302, 303, 307].includes(signedOut.status), `signed out: ${signedOut.status}`);
  });
});
