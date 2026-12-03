// What a verification and a withdrawal do to assessments (D4, D6): runs that were
// parked for a domain return to the queue when the domain is verified again, by any
// of the five methods, and open runs end at no charge when staff withdraw the proof.
// The customer reads both on the domains page and in the mail.
//
// No run is ever claimed here. Runs are arranged with their hold in the database and
// closed again at the end of every scenario.

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { disconnect, prisma } from "../support/db.mjs";
import { uniqueEmail, uniqueHost } from "../support/factories.mjs";
import { waitForApp } from "../support/http.mjs";
import { runJob } from "../support/jobs.mjs";
import { waitForMail } from "../support/mail.mjs";
import {
  adminAction,
  adminClient,
  checkNow,
  closeRunFixtures,
  closedByAnotherSuite,
  codeFromMail,
  domainPage,
  enterCode,
  getPage,
  networkReady,
  openRunFixture,
  publishFile,
  publishMeta,
  publishTxt,
  publishValueFor,
  sendCode,
  signedInCustomer,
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

const runRow = (id) => prisma.run.findUniqueOrThrow({ where: { id } });
const domainRow = (id) => prisma.domain.findUniqueOrThrow({ where: { id } });
const wallet = (userId) => prisma.wallet.findUniqueOrThrow({ where: { userId } });
const textOf = (html) => html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");

/**
 * The queue is one line for every suite, and the suites that claim runs empty it first.
 * A fixture run that is QUEUED or RUNNING can be closed under a scenario's feet that way.
 * When that happened the scenario is played again with fresh fixtures, three times at most.
 * Any other failure is a failure. `track` registers a fixture run of the scenario.
 */
async function undisturbed(scenario) {
  for (let attempt = 1; ; attempt++) {
    const mine = [];
    const track = (run) => {
      mine.push(run.id);
      opened.push(run.id);
      return run;
    };
    try {
      await scenario(track);
      return;
    } catch (error) {
      if (attempt >= 3 || !(await closedByAnotherSuite(mine))) throw error;
    } finally {
      await closeRunFixtures(mine);
    }
  }
}

/** A customer whose verification has lapsed while one assessment was waiting to start. */
async function customerWithParkedRun(track, prefix, { method = "email" } = {}) {
  const customer = await signedInCustomer(uniqueEmail(prefix));
  const host = uniqueHost(prefix);
  const { domain } = await verifiedDomainFixture(customer.user, host, { method, expiresInDays: -1, verifiedDaysAgo: 91 });
  const run = track(await openRunFixture(customer.user, domain, { status: "PENDING_VERIFICATION" }));
  return { ...customer, host, domain, run };
}

async function verifyByRoleMailbox({ client, domain, host }) {
  const since = Date.now();
  const sent = await sendCode(client, domain.id, `security@${host}`);
  assert.equal(sent.notice, "sent", JSON.stringify(sent));
  const code = codeFromMail(await waitForMail({ to: `security@${host}`, since }));
  return enterCode(client, domain.id, code);
}

/** The run is back in line, exactly where it was, and the lifecycle left its own record of it. */
async function assertResumed(run, domain) {
  const now = await runRow(run.id);
  assert.equal(now.status, "QUEUED", "the parked run is queued again");
  assert.equal(now.queuedAt.getTime(), run.queuedAt.getTime(), "it kept its place in the queue");
  assert.equal(now.chargedCents, 0);
  assert.deepEqual((await domainRow(domain.id)).evidence.resumedRuns, [run.id], "the domain remembers which runs it put back");
  assert.equal(await prisma.auditLog.count({ where: { action: "run.resume", target: `run:${run.id}` } }), 1, "one audit row for the resume");
}

// ------------------------------------------------------------------ resume

describe("verifying again puts parked assessments back in the queue (D4)", () => {
  test("the page says what is waiting, and the role-mailbox proof brings it back", () =>
    undisturbed(async (track) => {
      const customer = await customerWithParkedRun(track, "resume");
      const { client, domain, host, run } = customer;

      const list = textOf(await (await getPage(client, "/domains")).text());
      assert.match(list, /1 assessment waits for this domain to be verified again\./);
      const waiting = await domainPage(client, domain.id, "email");
      assert.match(waiting.html, /data-runs="parked"/);
      assert.match(textOf(waiting.html), /1 assessment for this domain waits for a valid proof\. Verify the domain and it returns to its place in the queue\. A run that waits longer than 7 days is cancelled, and nothing is charged for it\./);
      assert.ok(waiting.html.includes(`/assessments/${run.id}`), "with a link to the assessment");

      const verified = await verifyByRoleMailbox(customer);
      assert.equal(verified.status, 303);
      assert.equal(verified.notice, "verified-resumed");
      await assertResumed(run, domain);

      const done = await (await getPage(client, `/domains?domain=${domain.id}&notice=verified-resumed`)).text();
      assert.match(textOf(done), /Domain verified\. Every assessment that waited for this proof is back in the queue, in its old place\./);
      assert.match(done, /data-runs="resumed"/);
      assert.match(textOf(done), /1 assessment that waited for this proof is back in the queue, in its old place\./);
      assert.ok(!/data-runs="parked"/.test(done), "nothing is waiting any more");
      assert.ok(done.includes(`/assessments/${run.id}`));

      // The note is about now: once the run has left the queue, the page stops saying it is in it.
      await closeRunFixtures([run.id]);
      const later = await domainPage(client, domain.id);
      assert.ok(!/data-runs=/.test(later.html), "no note about a run that is no longer queued");

      const notice = await prisma.notification.findFirst({ where: { userId: customer.user.id, title: `${host} verified` }, orderBy: { createdAt: "desc" } });
      assert.match(notice.body, /1 assessment that waited for this proof is back in the queue\./);
    }));

  test("a DNS record brings it back", { skip: needsNetwork() }, () =>
    undisturbed(async (track) => {
      const customer = await customerWithParkedRun(track, "resume-dns", { method: "dns" });
      await publishTxt(customer.host, [publishValueFor(customer.domain)]);
      const verified = await checkNow(customer.client, customer.domain.id, "dns");
      assert.equal(verified.notice, "verified-resumed", JSON.stringify(verified));
      await assertResumed(customer.run, customer.domain);
    }));

  test("a file on the site brings it back", { skip: needsNetwork() }, () =>
    undisturbed(async (track) => {
      const customer = await customerWithParkedRun(track, "resume-file", { method: "file" });
      await publishFile(customer.host, publishValueFor(customer.domain));
      const verified = await checkNow(customer.client, customer.domain.id, "file");
      assert.equal(verified.notice, "verified-resumed", JSON.stringify(verified));
      await assertResumed(customer.run, customer.domain);
    }));

  test("a meta tag brings it back", { skip: needsNetwork() }, () =>
    undisturbed(async (track) => {
      const customer = await customerWithParkedRun(track, "resume-meta", { method: "meta" });
      await publishMeta(customer.host, publishValueFor(customer.domain));
      const verified = await checkNow(customer.client, customer.domain.id, "meta");
      assert.equal(verified.notice, "verified-resumed", JSON.stringify(verified));
      await assertResumed(customer.run, customer.domain);
    }));

  test("an approved signed authorization brings it back, and the mail says so", () =>
    undisturbed(async (track) => {
      const customer = await customerWithParkedRun(track, "resume-signed", { method: "manual" });
      const { client, domain, host, run } = customer;
      assert.equal((await uploadAuthorization(client, domain.id)).notice, "submitted");
      const request = await prisma.domainVerification.findFirstOrThrow({ where: { domainId: domain.id, method: "manual", usedAt: null } });
      assert.equal((await runRow(run.id)).status, "PENDING_VERIFICATION", "an upload alone changes nothing for the run");

      const since = Date.now();
      const approved = await adminAction(admin, `/admin/verifications?request=${request.id}`, (form) => form.includes('name="channel"'), {
        channel: "phone",
        note: "Called the published number of the organisation and the signer confirmed the statement.",
      });
      assert.equal(approved.done, "approved", JSON.stringify(approved));
      await assertResumed(run, domain);

      const page = await domainPage(client, domain.id);
      assert.match(page.html, /data-runs="resumed"/);
      const record = await (await getPage(admin, `/admin/verifications?domain=${domain.id}`)).text();
      assert.ok(textOf(record).includes(`Runs put back in the queue by the last proof: ${run.id}`), "staff see it in the proof record");
      // The run has been seen in the queue. The mail is read after it left, so it waits in nobody's way.
      await closeRunFixtures([run.id]);

      const mail = await waitForMail({ to: customer.email, subject: `Signed authorization for ${host} approved`, since });
      assert.match(mail.text, /1 assessment that waited for this proof is back in the queue\./);
      assert.match(mail.text, new RegExp(`/domains\\?domain=${domain.id}`));
    }));

  test("a first verification with nothing waiting says nothing about runs", async () => {
    const customer = await signedInCustomer(uniqueEmail("plain"));
    const host = uniqueHost("plain");
    const { domain } = await verifiedDomainFixture(customer.user, host, { expiresInDays: -1, verifiedDaysAgo: 91 });
    const verified = await verifyByRoleMailbox({ client: customer.client, domain, host });
    assert.equal(verified.notice, "verified");
    const page = await domainPage(customer.client, domain.id);
    assert.ok(!/data-runs=/.test(page.html));
    assert.equal((await domainRow(domain.id)).evidence.resumedRuns, undefined);
  });

  test("only runs of that domain are touched", () =>
    undisturbed(async (track) => {
      const customer = await customerWithParkedRun(track, "resume-own");
      const otherHost = uniqueHost("resume-other");
      const other = await verifiedDomainFixture(customer.user, otherHost, { expiresInDays: -1, verifiedDaysAgo: 91 });
      const otherRun = track(await openRunFixture(customer.user, other.domain, { status: "PENDING_VERIFICATION" }));

      assert.equal((await verifyByRoleMailbox(customer)).notice, "verified-resumed");
      assert.equal((await runRow(customer.run.id)).status, "QUEUED");
      assert.equal((await runRow(otherRun.id)).status, "PENDING_VERIFICATION", "a run of another domain keeps waiting");
    }));
});

// ------------------------------------------------------------------ cancel

describe("withdrawing a proof ends the open assessments at no charge (D6)", () => {
  test("queued and parked runs are cancelled, the hold comes back and the customer reads why", () =>
    undisturbed(async (track) => {
      const customer = await signedInCustomer(uniqueEmail("cancel"));
      const host = uniqueHost("cancel");
      const { domain } = await verifiedDomainFixture(customer.user, host);
      // The other domain has lapsed, so its run waits for a reason and no sweep puts it back in line meanwhile.
      const otherHost = uniqueHost("cancel-other");
      const other = await verifiedDomainFixture(customer.user, otherHost, { expiresInDays: -1, verifiedDaysAgo: 91 });
      const untouched = track(await openRunFixture(customer.user, other.domain, { status: "PENDING_VERIFICATION" }));
      const parked = track(await openRunFixture(customer.user, domain, { status: "PENDING_VERIFICATION", budgetCents: 20000 }));
      // The queued run comes last: it is in the open queue only for the moment until the withdrawal.
      const queued = track(await openRunFixture(customer.user, domain, { status: "QUEUED", budgetCents: 5000 }));
      const held = (await wallet(customer.user.id)).heldCents;
      assert.equal(held, 5000 + 20000 + 5000);

      const since = Date.now();
      const reason = "An abuse notice says this account may not order tests for the site.";
      const done = await adminAction(admin, `/admin/verifications?domain=${domain.id}`, 'name="reason"', { reason });
      assert.equal(done.done, "revoked", JSON.stringify(done));

      const stored = await domainRow(domain.id);
      assert.equal(stored.status, "REVOKED");
      assert.deepEqual([...stored.evidence.cancelledRuns].sort(), [queued.id, parked.id].sort());
      for (const run of [queued, parked]) {
        const now = await runRow(run.id);
        assert.equal(now.status, "CANCELLED", `${run.status} run is cancelled`);
        assert.equal(now.chargedCents, 0, "nothing is charged");
        assert.ok(now.finishedAt);
      }
      assert.equal((await runRow(untouched.id)).status, "PENDING_VERIFICATION", "a run of another domain is not touched");
      const after = await wallet(customer.user.id);
      assert.equal(after.heldCents, 5000, "both holds are released, the other run keeps its own");
      assert.equal(after.balanceCents, 30000, "the balance is untouched");

      const mail = await waitForMail({ to: customer.email, subject: `Verification of ${host} was withdrawn`, since });
      assert.ok(mail.text.includes(reason));
      assert.match(mail.text, /2 assessments for this domain were cancelled\. Nothing was charged for them, and what was held for them is back on your balance\./);

      const page = await domainPage(customer.client, domain.id);
      assert.match(page.html, /data-state="revoked"/);
      assert.match(page.html, /data-runs="cancelled"/);
      assert.match(textOf(page.html), /2 assessments for this domain were cancelled when the verification was withdrawn\. Nothing was charged, and what was held for them is back on your balance\./);
      for (const run of [queued, parked]) assert.ok(page.html.includes(`/assessments/${run.id}`));

      const record = textOf(await (await getPage(admin, `/admin/verifications?domain=${domain.id}`)).text());
      assert.match(record, /Runs cancelled or told to stop at the withdrawal: /);
      for (const run of [queued, parked]) assert.ok(record.includes(run.id));
    }));

  test("a run a worker is busy with gets a stop order, and nobody is told its budget is back before it is", () =>
    undisturbed(async (track) => {
      const customer = await signedInCustomer(uniqueEmail("cancel-busy"));
      const host = uniqueHost("cancel-busy");
      const { domain } = await verifiedDomainFixture(customer.user, host);
      const started = new Date();
      const busy = track(
        await openRunFixture(customer.user, domain, {
          status: "RUNNING",
          data: { startedAt: started, heartbeatAt: started, leaseExpiresAt: new Date(started.getTime() + 10 * 60 * 1000) },
        }),
      );

      const since = Date.now();
      const done = await adminAction(admin, `/admin/verifications?domain=${domain.id}`, 'name="reason"', { reason: "The owner of the site asked us to stop." });
      assert.equal(done.done, "revoked", JSON.stringify(done));

      assert.deepEqual((await domainRow(domain.id)).evidence.cancelledRuns, [busy.id]);
      const ordered = await runRow(busy.id);
      assert.equal(ordered.status, "RUNNING", "the run ends when the worker has confirmed the stop");
      assert.ok(ordered.stopRequestedAt, "the stop order is on the run");
      assert.equal((await wallet(customer.user.id)).heldCents, 5000, "its hold is kept until then");

      const page = await domainPage(customer.client, domain.id);
      assert.match(page.html, /data-runs="stopping"/);
      assert.ok(!/data-runs="cancelled"/.test(page.html));
      assert.match(textOf(page.html), /1 assessment that was running when the verification was withdrawn is being stopped\. Nothing is charged for it, and what is held for it returns to your balance when it has stopped\./);
      assert.ok(page.html.includes(`/assessments/${busy.id}`));

      // Once the run has ended at no charge, the same page says that instead.
      await closeRunFixtures([busy.id]);
      const later = await domainPage(customer.client, domain.id);
      assert.match(later.html, /data-runs="cancelled"/);
      assert.ok(!/data-runs="stopping"/.test(later.html));

      const mail = await waitForMail({ to: customer.email, subject: `Verification of ${host} was withdrawn`, since });
      assert.match(mail.text, /1 assessment that was running is being stopped\. Nothing is charged for it, and what is held for it returns to your balance when it has stopped\./);
      assert.ok(!/is back on your balance/.test(mail.text), "the mail does not say the money is back yet");
    }));

  test("a withdrawal with no open runs cancels nothing and says nothing about runs", async () => {
    const customer = await signedInCustomer(uniqueEmail("cancel-none"));
    const host = uniqueHost("cancel-none");
    const { domain } = await verifiedDomainFixture(customer.user, host);
    const since = Date.now();
    const done = await adminAction(admin, `/admin/verifications?domain=${domain.id}`, 'name="reason"', { reason: "The customer asked us to withdraw it." });
    assert.equal(done.done, "revoked");
    const mail = await waitForMail({ to: customer.email, subject: `Verification of ${host} was withdrawn`, since });
    assert.ok(!/cancelled|stopped/.test(mail.text));
    const page = await domainPage(customer.client, domain.id);
    assert.ok(!/data-runs=/.test(page.html));
    assert.equal((await domainRow(domain.id)).evidence.cancelledRuns, undefined);
  });

  test("a customer who verifies again after a withdrawal starts clean", () =>
    undisturbed(async (track) => {
      const customer = await signedInCustomer(uniqueEmail("cancel-again"));
      const host = uniqueHost("cancel-again");
      const { domain } = await verifiedDomainFixture(customer.user, host);
      const run = track(await openRunFixture(customer.user, domain, { status: "PENDING_VERIFICATION" }));
      await adminAction(admin, `/admin/verifications?domain=${domain.id}`, 'name="reason"', { reason: "Withdrawn during a review of this account." });
      assert.equal((await runRow(run.id)).status, "CANCELLED");

      const verified = await verifyByRoleMailbox({ client: customer.client, domain, host });
      assert.equal(verified.notice, "verified", "a cancelled run is not brought back");
      assert.equal((await runRow(run.id)).status, "CANCELLED");
      const page = await domainPage(customer.client, domain.id);
      assert.match(page.html, /data-state="verified"/);
      assert.ok(!/data-runs=/.test(page.html), "the old note about cancelled runs is gone");
    }));
});

// ------------------------------------------------------------------ notices

describe("verification needed", () => {
  test("when a proof expires with an assessment queued, the notice and the mail say what waits (D16)", () =>
    undisturbed(async (track) => {
      const customer = await signedInCustomer(uniqueEmail("needed"));
      const host = uniqueHost("needed");
      const { domain } = await verifiedDomainFixture(customer.user, host, { expiresInDays: -1, verifiedDaysAgo: 91 });
      const run = track(await openRunFixture(customer.user, domain, { status: "PENDING_VERIFICATION" }));
      const since = Date.now();

      const job = await runJob("verification");
      assert.equal(job.status, 200, JSON.stringify(job.body));
      const mail = await waitForMail({ to: customer.email, subject: `Verification of ${host} has expired`, since });
      assert.match(mail.text, /You have 1 assessment queued for this domain\. It starts only after you verify the domain again\./);
      assert.match(mail.text, new RegExp(`/domains\\?domain=${domain.id}`));
      const notice = await prisma.notification.findFirst({ where: { userId: customer.user.id, kind: "verification_expired" } });
      assert.match(notice.body, /You have 1 assessment queued for this domain\./);
      assert.equal((await runRow(run.id)).status, "PENDING_VERIFICATION", "expiry itself does not touch the run");
    }));
});

test("this file did not leave a run in the queue", async () => {
  await closeRunFixtures(opened);
  const left = await prisma.run.count({ where: { id: { in: opened }, status: { in: ["QUEUED", "RUNNING", "REPORTING", "PENDING_VERIFICATION"] } } });
  assert.equal(left, 0);
});
