// The ownership proof behind a run (contract D4), checked for real: the verification
// area looks the DNS record up again when the run is about to start, against the fake
// DNS server of the test stack. A proof that is gone parks the run. A look that fails
// says nothing about the proof: the run keeps its place, the next customer is served,
// and only after half an hour the run is parked.

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { disconnect, prisma } from "../support/db.mjs";
import { createCustomer, createVerifiedDomain, uniqueEmail, uniqueHost } from "../support/factories.mjs";
import { Client, waitForApp } from "../support/http.mjs";
import { runJob } from "../support/jobs.mjs";
import { waitForMail } from "../support/mail.mjs";
import { PRICE, claimRun, closeRuns, createFastKey, drainQueue, feed, mustQueue, patient, runCustomer, seededWorker, textOf } from "../support/runs.mjs";
import { TXT_LABEL, dns, networkReady, publishTxt, publishValueFor, removeTxt } from "../support/verify.mjs";

await waitForApp();
const network = await networkReady();
const needsNetwork = () => (network.ready ? false : `skipped: ${network.reason}`);

const worker = seededWorker();
const created = [];
const hosts = [];
const MINUTE = 60_000;

before(async () => {
  await waitForApp();
});

after(async () => {
  await closeRuns(created);
  for (const host of hosts) await removeTxt(host).catch(() => undefined);
  await disconnect();
});

const runRow = (id) => prisma.run.findUniqueOrThrow({ where: { id } });
const recordOf = (runId) => prisma.runAuthorization.findUniqueOrThrow({ where: { runId } });
const heldOf = async (userId) => (await prisma.wallet.findUniqueOrThrow({ where: { userId } })).heldCents;

/** A customer whose domain is proven by a DNS record that is really published on the fake DNS server. */
async function dnsCustomer(prefix) {
  const { user } = await createCustomer({ email: uniqueEmail(prefix), balanceCents: PRICE.RECON });
  const host = uniqueHost(prefix);
  hosts.push(host);
  const domain = await createVerifiedDomain(user.id, host, { method: "dns" });
  const value = publishValueFor(domain);
  await publishTxt(host, value);
  await createFastKey(user.id);
  const client = patient(new Client());
  await client.loginAs(user.email);
  return { user, domain, host, value, client };
}

/** The resolver answers again and the record is in place: forget the failures of the name, publish the value. */
async function recover(customer) {
  await removeTxt(customer.host);
  await publishTxt(customer.host, customer.value);
}

async function queueFor(customer) {
  const runId = await mustQueue(customer.client, { domainId: customer.domain.id });
  created.push(runId);
  return runId;
}

test("the authorization record of a run points at the proof it rests on", async () => {
  await drainQueue();
  const customer = await runCustomer({ prefix: "runs-proof" });
  const proof = await prisma.ownershipProof.findFirstOrThrow({ where: { domainId: customer.domain.id } });
  const runId = await mustQueue(customer.client, { domainId: customer.domain.id });
  created.push(runId);

  const record = await recordOf(runId);
  assert.equal(record.ownershipProofId, proof.id, "the proof row is linked");
  assert.deepEqual(
    [record.ownership.source, record.ownership.proofId, record.ownership.method, record.ownership.evidenceHash, record.ownership.hostname],
    ["proof", proof.id, "email", proof.evidenceHash, customer.domain.hostname],
    "and its facts are copied, so the record reads the same after a revocation",
  );
  assert.equal(record.ownership.validUntil, proof.validUntil.toISOString());
  const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "run.queue", target: `run:${runId}` } });
  assert.equal(audit.meta.ownershipProofId, proof.id);

  // A role-mailbox proof has nothing to look up: status and expiry decide, and the record says so.
  await claimRun(worker, runId);
  const started = await recordOf(runId);
  assert.deepEqual([started.recheck.ok, started.recheck.live, started.recheck.proofId, started.recheck.attempt], [true, false, proof.id, 1]);
  assert.equal((await worker.complete(runId, { status: "FAILED" })).status, 200);
});

describe("a proof by DNS record is looked up again when the run starts", { skip: needsNetwork() }, () => {
  test("the record is still there: the run starts, and the start record says it was looked up", async () => {
    await drainQueue();
    const customer = await dnsCustomer("runs-dns-ok");
    const runId = await queueFor(customer);
    const before = (await dns.queries(`${TXT_LABEL}.${customer.host}`)).length;

    await claimRun(worker, runId);
    const record = await recordOf(runId);
    assert.deepEqual([record.recheck.ok, record.recheck.live, record.recheck.attempt], [true, true, 1]);
    assert.ok((await dns.queries(`${TXT_LABEL}.${customer.host}`)).length > before, "the TXT record was really asked for at claim");
    assert.equal((await runRow(runId)).ownershipRetrySince, null);
    assert.equal((await worker.complete(runId, { status: "FAILED" })).status, 200);
  });

  test("the record was removed after queueing: the run is parked at claim, the next customer is served, and the run returns when the record is back", async () => {
    await drainQueue();
    const since = Date.now();
    const gone = await dnsCustomer("runs-dns-gone");
    const next = await runCustomer({ prefix: "runs-dns-next" });
    const parked = await queueFor(gone);
    const good = await mustQueue(next.client, { domainId: next.domain.id });
    created.push(good);
    const queuedAt = (await runRow(parked)).queuedAt;

    // The customer removes the TXT record while the run waits in line.
    await removeTxt(gone.host);
    await drainQueue({ keepRunIds: [parked, good] });

    const claim = await worker.claim();
    assert.equal(claim.body.run?.id, good, "the same claim serves the customer behind");
    let run = await runRow(parked);
    assert.deepEqual([run.status, run.workerId, run.attempts, run.ownershipRetrySince], ["PENDING_VERIFICATION", null, 0, null]);
    assert.equal(await heldOf(gone.user.id), PRICE.RECON, "the hold is kept while the run is parked");
    const record = await recordOf(parked);
    assert.deepEqual([record.recheck.ok, record.recheck.transient, record.recheck.reason], [false, false, "proof-missing"]);
    assert.ok(record.recheck.parkedAt, "the moment of parking is on record");
    const domain = await prisma.domain.findUniqueOrThrow({ where: { id: gone.domain.id } });
    assert.equal(domain.status, "VERIFIED", "the check at claim reads, it does not change the domain");

    const mail = await waitForMail({ to: gone.user.email, subject: `Verify ${gone.host} again to start your assessment`, since });
    assert.match(mail.text, /the DNS record, file or meta tag that proves you control .+ was not there any more/);
    assert.ok(mail.text.includes("Put it back and the run returns to the queue by itself within a quarter of an hour, at its old place."), mail.text);
    assert.ok(mail.text.includes("If the proof is not back within 7 days, the run is cancelled, the hold is released and nothing is charged."));
    const live = await feed(gone.client, parked);
    assert.deepEqual([live.body.status, live.body.queue.state], ["PENDING_VERIFICATION", "parked"]);
    const page = textOf(await (await gone.client.get(`/assessments/${parked}`)).text());
    assert.match(page, /This run waits for a new ownership proof of its domain/);
    assert.equal((await worker.complete(good, { status: "FAILED" })).status, 200);
    assert.deepEqual((await worker.claim()).body, { run: null }, "a parked run is not in the line");

    // Still gone: the job looks, finds nothing and leaves the run parked.
    const looked = await runJob("runs");
    assert.ok(!looked.body.result.resumed.includes(parked));
    assert.equal((await runRow(parked)).status, "PENDING_VERIFICATION");
    assert.ok((await recordOf(parked)).recheck.resumeCheckedAt, "the look is noted, so the domain is not asked again every minute");

    // The record is put back. Nobody presses a button: the job finds it, ten minutes after its last look.
    await publishTxt(gone.host, gone.value);
    const tooSoon = await runJob("runs");
    assert.ok(!tooSoon.body.result.resumed.includes(parked), "not asked again within ten minutes");
    const kept = await recordOf(parked);
    await prisma.runAuthorization.update({
      where: { runId: parked },
      data: { recheck: { ...kept.recheck, resumeCheckedAt: new Date(Date.now() - 11 * MINUTE).toISOString() } },
    });
    const job = await runJob("runs");
    assert.ok(job.body.result.resumed.includes(parked), "the run is back by itself");
    run = await runRow(parked);
    assert.equal(run.status, "QUEUED");
    assert.equal(run.queuedAt.getTime(), queuedAt.getTime(), "at its old place in the line");

    const back = await claimRun(worker, parked);
    assert.equal(back.run.attempt, 1, "the parked claim was not an attempt");
    assert.deepEqual([(await recordOf(parked)).recheck.ok, (await recordOf(parked)).recheck.live], [true, true]);
    assert.equal((await worker.complete(parked, { status: "FAILED" })).status, 200);
  });

  test("a look-up that fails does not park the run and does not block the line: the run is skipped, tried again, and parked only after half an hour", async () => {
    await drainQueue();
    const since = Date.now();
    const flaky = await dnsCustomer("runs-dns-flaky");
    const next = await runCustomer({ prefix: "runs-dns-behind" });
    const waiting = await queueFor(flaky);
    const good = await mustQueue(next.client, { domainId: next.domain.id });
    created.push(good);
    await drainQueue({ keepRunIds: [waiting, good] });

    // The resolver answers SERVFAIL for this name: we cannot look, which says nothing about the proof.
    await dns.fail(`${TXT_LABEL}.${flaky.host}`, "servfail", 50);
    const claim = await worker.claim();
    assert.equal(claim.body.run?.id, good, "the worker is given the next customer's run");
    let run = await runRow(waiting);
    assert.equal(run.status, "QUEUED", "the run keeps its place");
    assert.ok(run.ownershipRetrySince, "the retry clock started");
    const firstFailure = run.ownershipRetrySince.getTime();
    let record = await recordOf(waiting);
    assert.deepEqual([record.recheck.ok, record.recheck.transient, record.recheck.reason], [false, true, "lookup-failed"]);
    assert.equal(await prisma.notification.count({ where: { userId: flaky.user.id, kind: "verification_needed" } }), 0, "the customer is not bothered yet");
    assert.equal((await worker.complete(good, { status: "FAILED" })).status, 200);

    // Within a minute of a failed look the name is not asked again, on any poll.
    const asked = (await dns.queries(`${TXT_LABEL}.${flaky.host}`)).length;
    assert.deepEqual((await worker.claim()).body, { run: null });
    assert.equal((await dns.queries(`${TXT_LABEL}.${flaky.host}`)).length, asked, "no second look-up within a minute");

    // Twenty minutes of failing: still queued, the clock still shows the first failure.
    const backdate = (minutes) =>
      Promise.all([
        prisma.run.update({ where: { id: waiting }, data: { ownershipRetrySince: new Date(Date.now() - minutes * MINUTE) } }),
        prisma.runAuthorization.update({ where: { runId: waiting }, data: { recheckedAt: new Date(Date.now() - 2 * MINUTE) } }),
      ]);
    await backdate(20);
    assert.deepEqual((await worker.claim()).body, { run: null });
    run = await runRow(waiting);
    assert.equal(run.status, "QUEUED");
    assert.ok(Math.abs(run.ownershipRetrySince.getTime() - (Date.now() - 20 * MINUTE)) < 5000, "a later failure does not restart the clock");
    assert.ok(firstFailure > 0);

    // Past half an hour: now the run is parked and the customer is told what happened.
    await backdate(31);
    assert.deepEqual((await worker.claim()).body, { run: null });
    run = await runRow(waiting);
    assert.deepEqual([run.status, run.ownershipRetrySince], ["PENDING_VERIFICATION", null]);
    record = await recordOf(waiting);
    assert.deepEqual([record.recheck.ok, record.recheck.reason], [false, "lookup-failed"]);
    const mail = await waitForMail({ to: flaky.user.email, subject: `Verify ${flaky.host} again to start your assessment`, since });
    assert.match(mail.text, /For half an hour we could not check whether you still control/);
    assert.ok(mail.text.includes("The run returns to the queue by itself, at its old place, as soon as the check works again."), mail.text);
    assert.ok(mail.text.includes("If the check still fails after 7 days, the run is cancelled, the hold is released and nothing is charged."));
    assert.equal(await heldOf(flaky.user.id), PRICE.RECON);

    // The resolver works again: the run returns by itself and starts.
    await recover(flaky);
    const job = await runJob("runs");
    assert.ok(job.body.result.resumed.includes(waiting), "back in the line once the look works again");
    run = await runRow(waiting);
    assert.deepEqual([run.status, run.ownershipRetrySince], ["QUEUED", null]);
    const started = await claimRun(worker, waiting);
    assert.equal(started.run.id, waiting);
    assert.equal((await worker.complete(waiting, { status: "FAILED" })).status, 200);
  });

  test("the host now points at a private address: the run is parked with a sentence about the address, and returns by itself once the address is public again", async () => {
    await drainQueue();
    const since = Date.now();
    // A role-mailbox proof: nothing to look up but the address of the host (Q&A D5, D24).
    const customer = await runCustomer({ prefix: "runs-private" });
    const host = customer.domain.hostname;
    hosts.push(host);
    const runId = await queueFor(customer);
    const queuedAt = (await runRow(runId)).queuedAt;
    await drainQueue({ keepRunIds: [runId] });

    // The customer's DNS now sends the host into a private network.
    await dns.set(host, "A", ["10.0.0.5"]);
    assert.deepEqual((await worker.claim()).body, { run: null }, "the run is not handed to a worker");
    let run = await runRow(runId);
    assert.deepEqual([run.status, run.workerId, run.attempts], ["PENDING_VERIFICATION", null, 0]);
    const record = await recordOf(runId);
    assert.deepEqual([record.recheck.ok, record.recheck.transient, record.recheck.reason], [false, false, "private-address"]);
    assert.equal(await heldOf(customer.user.id), PRICE.RECON, "the hold is kept while the run is parked");

    // The customer is told what is wrong and what fixes it: the address, not a proof to put back or to renew.
    const subject = `Point ${host} at a public address to start your assessment`;
    const mail = await waitForMail({ to: customer.user.email, subject, since });
    assert.ok(mail.text.includes(`${host} now points at a private or reserved address, which we never test.`), mail.text);
    assert.ok(mail.text.includes("Point it at a public address again and the run returns to the queue by itself within a quarter of an hour, at its old place."));
    assert.ok(mail.text.includes("If it still points at a private address after 7 days, the run is cancelled, the hold is released and nothing is charged."));
    assert.ok(!/put it back|DNS record, file or meta tag|Verify the domain again/i.test(mail.text), "not the advice for another reason");
    const notice = await prisma.notification.findFirstOrThrow({ where: { userId: customer.user.id, kind: "verification_needed" } });
    assert.deepEqual([notice.title, notice.href], [subject, "/domains"]);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "run.verification_needed", target: `run:${runId}` } });
    assert.equal(audit.meta.reason, "private-address");

    // A public address again (here: none at all, which is nothing to reach). Nobody presses a button: the runs job looks.
    await dns.remove(host);
    let resumed = false;
    for (let round = 0; round < 6 && !resumed; round++) {
      resumed = (await runJob("runs")).body.result.resumed.includes(runId);
      if (resumed) break;
      // Other parked runs were looked at first, or this one was looked at a moment ago: make its last look ten minutes old.
      const kept = await recordOf(runId);
      await prisma.runAuthorization.update({ where: { runId }, data: { recheck: { ...kept.recheck, resumeCheckedAt: new Date(Date.now() - 11 * MINUTE).toISOString() } } });
    }
    assert.ok(resumed, "the run is back by itself");
    run = await runRow(runId);
    assert.deepEqual([run.status, run.queuedAt.getTime()], ["QUEUED", queuedAt.getTime()], "at its old place in the line");
    const started = await claimRun(worker, runId);
    assert.equal(started.run.attempt, 1, "the parked claim was not an attempt");
    assert.equal((await worker.complete(runId, { status: "FAILED" })).status, 200);
  });

  test("a look-up that fails once and works on the next try: the run starts and the clock is cleared", async () => {
    await drainQueue();
    const customer = await dnsCustomer("runs-dns-once");
    const runId = await queueFor(customer);
    await drainQueue({ keepRunIds: [runId] });
    await dns.fail(`${TXT_LABEL}.${customer.host}`, "servfail", 50);
    assert.deepEqual((await worker.claim()).body, { run: null });
    assert.ok((await runRow(runId)).ownershipRetrySince);

    // The resolver recovers. A minute later the next claim looks again.
    await recover(customer);
    await prisma.runAuthorization.update({ where: { runId }, data: { recheckedAt: new Date(Date.now() - 2 * MINUTE) } });
    const claim = await worker.claim();
    assert.equal(claim.body.run?.id, runId);
    const run = await runRow(runId);
    assert.deepEqual([run.status, run.ownershipRetrySince], ["RUNNING", null]);
    assert.equal(await prisma.notification.count({ where: { userId: customer.user.id, kind: "verification_needed" } }), 0);
    assert.equal((await worker.complete(runId, { status: "FAILED" })).status, 200);
  });
});
