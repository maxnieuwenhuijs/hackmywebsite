// Scenario S2 of docs/SIMULATION-OPEN-DECISIONS.md (D2): the source address of a run is measured,
// not merely registered. On every heartbeat the portal takes the address the request came from
// (Run.sourceIpMeasured, Run.sourceIpMeasuredAt) and compares it, and the address the worker says it
// observes (egressIp), with the address it assigned to the run (Run.egressIp).
//
//   - a matching address passes, and the customer's run page says so;
//   - no measured address on two heartbeats in a row ends the run INCONCLUSIVE, reason
//     "egress address not measured";
//   - another address ends it at once INCONCLUSIVE, reason "egress address mismatch", opens (or
//     updates) a ticket for the abuse desk with its alert mail, keeps no report and releases the
//     customer's hold in the ledger.
//
// In production every request of the worker leaves through the egress tunnel and reaches the portal
// through our own proxy, which appends the address it saw to x-forwarded-for. The test stack has no
// tunnel: a worker client says the address itself in x-forwarded-for, which the app trusts with one
// proxy hop (TRUSTED_PROXY_HOPS, default 1). "unknown" is what a proxy sends when it cannot tell.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { disconnect, prisma } from "../support/db.mjs";
import { createCustomer } from "../support/factories.mjs";
import { waitForApp } from "../support/http.mjs";
import { waitForMail } from "../support/mail.mjs";
import {
  adminClient,
  claimRun,
  closeRuns,
  createWorker,
  drainQueue,
  mustQueue,
  removeWorker,
  runCustomer,
  seededWorker,
  textOf,
  uploadReport,
} from "../support/runs.mjs";
import { WorkerClient } from "../support/worker.mjs";

/** The source address of the seeded worker, inside the seeded demo pool. */
const ASSIGNED = "203.0.113.10";
/** An address of the scenario's mismatch transcript: not ours. */
const ELSEWHERE = "198.51.100.7";
const ABUSE_DESK = "abuse@hackmywebsite.ai";

const worker = seededWorker();
const created = [];
const extraWorkers = [];
const customerIds = [];

before(async () => {
  await waitForApp();
});

after(async () => {
  await closeRuns(created);
  for (const extra of extraWorkers) await removeWorker(extra);
  // The tickets the portal opened for these runs, with their timelines.
  const tickets = await prisma.abuseTicket.findMany({
    where: { OR: [{ runId: { in: created } }, { createdBy: "system", sourceIp: ELSEWHERE }] },
    select: { id: true, reference: true },
  });
  await prisma.auditLog.deleteMany({ where: { target: { in: tickets.map((ticket) => `abuse:${ticket.reference}`) } } });
  await prisma.abuseTicket.deleteMany({ where: { id: { in: tickets.map((ticket) => ticket.id) } } });
  // The abuse desk finds runs by a measured address: the wrong one of these runs must not turn up in another suite's search.
  await prisma.run.updateMany({ where: { id: { in: created }, sourceIpMeasured: ELSEWHERE }, data: { sourceIpMeasured: null } });
  if (customerIds.length) {
    await prisma.run.deleteMany({ where: { userId: { in: customerIds } } });
    await prisma.runAuthorization.deleteMany({ where: { userId: { in: customerIds } } });
    await prisma.ownershipProof.deleteMany({ where: { userId: { in: customerIds } } });
    await prisma.user.deleteMany({ where: { id: { in: customerIds } } });
  }
  await disconnect();
});

const runRow = (id) => prisma.run.findUniqueOrThrow({ where: { id } });

/** The same worker (the seeded token), seen by the portal as coming from `sourceIp`. */
const seenFrom = (sourceIp) => new WorkerClient({ sourceIp });

async function claimedRun(prefix) {
  await drainQueue();
  const customer = await runCustomer({ prefix });
  const runId = await mustQueue(customer.client, { domainId: customer.domain.id });
  created.push(runId);
  const claim = await claimRun(worker, runId);
  return { ...customer, runId, claim };
}

async function runPageText(client, runId) {
  const page = await client.get(`/assessments/${runId}`);
  assert.equal(page.status, 200, "the run page opens");
  return textOf(await page.text());
}

/** "Refunded automatically": nothing charged, and the whole hold back, as a RELEASE row in the ledger. */
async function assertHoldReleased(runId, userId) {
  const run = await runRow(runId);
  assert.equal(run.chargedCents, 0, "nothing is charged");
  const ledger = await prisma.ledgerEntry.findMany({ where: { runId }, orderBy: { createdAt: "asc" } });
  const release = ledger.find((entry) => entry.kind === "RELEASE");
  assert.ok(release, `a RELEASE row in the ledger, found ${ledger.map((entry) => entry.kind).join(", ")}`);
  assert.equal(release.amountCents, run.customerBudgetCents, "the whole hold comes back");
  assert.equal(release.meta.status, "INCONCLUSIVE");
  assert.ok(!ledger.some((entry) => entry.kind === "CHARGE" && entry.amountCents !== 0), "no charge row with an amount");
  const wallet = await prisma.wallet.findUniqueOrThrow({ where: { userId } });
  assert.equal(wallet.heldCents, 0, "nothing of this customer's balance is held any more");
}

test("a production claim needs an assigned egress address: a worker without one is given no run", async () => {
  await drainQueue();
  const customer = await runCustomer({ prefix: "egress-claim" });
  const runId = await mustQueue(customer.client, { domainId: customer.domain.id });
  created.push(runId);
  await drainQueue({ keepRunIds: [runId] });
  const noAddress = await createWorker({ egressIp: null, egressRange: null });
  extraWorkers.push(noAddress);
  assert.deepEqual((await noAddress.claim()).body, { run: null, reason: "egress_not_configured" });
  assert.equal((await runRow(runId)).status, "QUEUED", "the run waits for a worker with an address");
  const claim = await claimRun(worker, runId);
  assert.deepEqual(claim.egress, { ip: ASSIGNED, range: "203.0.113.0/28", region: "EU" }, "the claim names the address the traffic must leave from");
  assert.equal((await worker.complete(runId, { status: "FAILED", error: "egress claim test" })).status, 200);
});

test("a matching address passes: the portal stores what it measured, and the run page says it matches", async () => {
  const customer = await claimedRun("egress-match");
  const { runId } = customer;
  assert.equal(customer.claim.egress.ip, ASSIGNED);

  // The worker does not copy its address from configuration: it asks the portal which address it sees.
  const observed = await worker.call("GET", "/api/worker/egress");
  assert.equal(observed.status, 200);
  assert.equal(observed.body.sourceIp, ASSIGNED, "the address the portal sees the worker's requests come from");

  const beat = await worker.heartbeat(runId, { version: "egress-test-1", egressIp: observed.body.sourceIp });
  assert.equal(beat.status, 200, JSON.stringify(beat.body));
  assert.equal(beat.body.status, "RUNNING");
  assert.equal(beat.body.sourceIpMeasured, ASSIGNED, "the answer says what was measured");
  let run = await runRow(runId);
  assert.equal(run.sourceIpMeasured, ASSIGNED, "Run.sourceIpMeasured");
  assert.ok(run.sourceIpMeasuredAt && Date.now() - run.sourceIpMeasuredAt.getTime() < 60_000, "Run.sourceIpMeasuredAt is the moment of the heartbeat");
  assert.equal(run.status, "RUNNING");

  // A worker that leaves out its own observation is still measured: the portal's measurement decides.
  const again = await worker.heartbeat(runId, { version: "egress-test-1" });
  assert.equal(again.status, 200);
  run = await runRow(runId);
  assert.equal(run.sourceIpMeasured, ASSIGNED);
  assert.equal(run.status, "RUNNING");

  const text = await runPageText(customer.client, runId);
  assert.ok(text.includes(`Measured source: ${ASSIGNED} (matches the address assigned to this run).`), "the customer sees the measured address and that it matches");

  assert.equal((await worker.complete(runId, { status: "FAILED", error: "egress match test" })).status, 200);
  const afterwards = await runPageText(customer.client, runId);
  assert.ok(afterwards.includes(`Measured source: ${ASSIGNED} (matches the address assigned to this run).`), "the measurement stays with the run when it has ended");
});

test("no measured address on two heartbeats stops the run: INCONCLUSIVE, reason \"egress address not measured\", hold released", async () => {
  const customer = await claimedRun("egress-unmeasured");
  const { runId } = customer;
  const blind = seenFrom("unknown");

  const first = await blind.heartbeat(runId, { version: "egress-test-2", egressIp: ASSIGNED });
  assert.equal(first.status, 200, "one heartbeat without a measured address is tolerated");
  assert.equal(first.body.status, "RUNNING");
  assert.equal(first.body.sourceIpMeasured, null);
  assert.equal((await runRow(runId)).status, "RUNNING");

  const second = await blind.heartbeat(runId, { version: "egress-test-2", egressIp: ASSIGNED });
  assert.equal(second.status, 409, "the second one stops the run");
  assert.equal(second.body.error, "egress_not_measured");
  assert.equal(second.body.reason, "egress address not measured");
  assert.equal(second.body.status, "INCONCLUSIVE");
  assert.equal(second.body.cancelRequested, true, "the worker is told to stop all traffic");

  const run = await runRow(runId);
  assert.equal(run.status, "INCONCLUSIVE");
  assert.ok(run.error.startsWith("egress address not measured"), run.error);
  assert.equal(run.sourceIpMeasured, null);
  assert.ok(run.finishedAt);
  await assertHoldReleased(runId, customer.user.id);
  assert.equal(await prisma.egressAssignment.count({ where: { runId, releasedAt: null } }), 0, "the address is released");
  const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "run.egress_unmeasured", target: `run:${runId}` } });
  assert.equal(audit.meta.assigned, ASSIGNED);
  assert.equal(await prisma.abuseTicket.count({ where: { runId } }), 0, "the abuse desk is alerted for a mismatch, not for a missing measurement");

  const told = await prisma.notification.findFirst({ where: { userId: customer.user.id, kind: "inconclusive" } });
  assert.ok(told, "the customer is told the run ended without a result");
  assert.ok(told.body.includes("Nothing was charged"), told.body);

  assert.equal((await worker.heartbeat(runId, {})).status, 409, "the run is closed for every later heartbeat");
  const text = await runPageText(customer.client, runId);
  assert.ok(text.includes("Measured source: not measured."), "the run page says no address was measured");
});

test("another address stops the run at once: INCONCLUSIVE, reason \"egress address mismatch\", an alert for the abuse desk, no report, hold released", async () => {
  const customer = await claimedRun("egress-mismatch");
  const { runId } = customer;
  // The scanner already handed in a sealed report: a run that ends this way publishes none.
  assert.equal((await uploadReport(worker, runId, customer.claim.reportKey)).status, 200);
  assert.equal(await prisma.reportBundle.count({ where: { runId } }), 1);

  const since = Date.now();
  const elsewhere = seenFrom(ELSEWHERE);
  const beat = await elsewhere.heartbeat(runId, { version: "egress-test-3", egressIp: ELSEWHERE });
  assert.equal(beat.status, 409);
  assert.equal(beat.body.error, "egress_mismatch");
  assert.equal(beat.body.reason, "egress address mismatch");
  assert.equal(beat.body.status, "INCONCLUSIVE");
  assert.equal(beat.body.cancelRequested, true);

  const run = await runRow(runId);
  assert.equal(run.status, "INCONCLUSIVE");
  assert.ok(run.error.startsWith("egress address mismatch"), run.error);
  assert.ok(run.error.includes(ASSIGNED) && run.error.includes(ELSEWHERE), "staff read both addresses in the reason");
  assert.equal(run.sourceIpMeasured, ELSEWHERE, "what was measured is kept for the abuse desk");
  await assertHoldReleased(runId, customer.user.id);
  assert.equal(await prisma.reportBundle.count({ where: { runId } }), 0, "the uploaded report is withdrawn: no report is published");
  const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "run.egress_mismatch", target: `run:${runId}` } });
  assert.deepEqual(audit.meta, { assigned: ASSIGNED, measured: ELSEWHERE, reported: ELSEWHERE });

  // The abuse desk: a ticket opened by the portal, about this run and the address, and its alert mail.
  const ticket = await prisma.abuseTicket.findFirstOrThrow({ where: { runId } });
  assert.equal(ticket.createdBy, "system");
  assert.equal(ticket.sourceIp, ELSEWHERE);
  assert.equal(ticket.target, customer.domain.hostname);
  assert.equal(ticket.userId, customer.user.id);
  assert.notEqual(ticket.status, "closed");
  assert.ok(ticket.runStoppedAt, "the stop is on the ticket");
  assert.ok(ticket.authorization, "the run's authorization record is frozen on the ticket");
  assert.ok(ticket.notes.includes(ASSIGNED) && ticket.notes.includes(ELSEWHERE), ticket.notes);
  const opened = await prisma.auditLog.findFirstOrThrow({ where: { action: "abuse.ticket.create", target: `abuse:${ticket.reference}` } });
  assert.equal(opened.meta.source, "egress-mismatch");
  const alert = await waitForMail({ to: ABUSE_DESK, subject: `New abuse ticket ${ticket.reference}`, since });
  assert.ok(alert, "the abuse desk gets the alert mail");

  const admin = await adminClient();
  const ticketPage = await admin.get(`/admin/abuse/${ticket.id}`);
  assert.equal(ticketPage.status, 200);
  assert.ok(textOf(await ticketPage.text()).includes(ELSEWHERE));

  const told = await prisma.notification.findFirst({ where: { userId: customer.user.id, kind: "inconclusive" } });
  assert.ok(told && told.body.includes("Nothing was charged"), "the customer is told, and that nothing was charged");
  const text = await runPageText(customer.client, runId);
  assert.ok(text.includes(`Measured source: ${ELSEWHERE}`), "the run page names the measured address");
  assert.ok(!text.includes("(matches the address assigned to this run)"), "and does not claim it matches");

  // A second run that leaves from the same wrong address updates the open alert instead of opening another.
  const runId2 = await mustQueue(customer.client, { domainId: customer.domain.id });
  created.push(runId2);
  await claimRun(worker, runId2);
  const again = await seenFrom(ELSEWHERE).heartbeat(runId2, { version: "egress-test-3" });
  assert.equal(again.status, 409);
  assert.equal(again.body.error, "egress_mismatch");
  assert.equal((await runRow(runId2)).status, "INCONCLUSIVE");
  assert.equal(await prisma.abuseTicket.count({ where: { createdBy: "system", sourceIp: ELSEWHERE, status: { not: "closed" } } }), 1, "one open alert per address");
  const updated = await prisma.abuseTicket.findUniqueOrThrow({ where: { id: ticket.id } });
  assert.ok(updated.notes.includes(runId2), "the open ticket names the second run");
  const update = await prisma.auditLog.findFirstOrThrow({ where: { action: "abuse.ticket.update", target: `abuse:${ticket.reference}` }, orderBy: { createdAt: "desc" } });
  assert.equal(update.meta.source, "egress-mismatch");
  assert.equal(update.meta.runId, runId2);
  await assertHoldReleased(runId2, customer.user.id);
});

test("runs from before the measurement stay readable: the run page says \"not measured\"", async () => {
  // A finished run as it was stored before the migration: an assigned address, no measured one.
  const customer = await createCustomer({ verifiedDomain: true });
  customerIds.push(customer.user.id);
  const legacy = await prisma.run.create({
    data: {
      userId: customer.user.id,
      domainId: customer.domain.id,
      url: `https://${customer.domain.hostname}/`,
      host: customer.domain.hostname,
      tier: "RECON",
      mode: "RECON",
      status: "COMPLETE",
      customerBudgetCents: 5000,
      internalCapCents: 400,
      internalCostCents: 120,
      chargedCents: 1500,
      egressIp: ASSIGNED,
      egressRange: "203.0.113.0/28",
      egressAssignedAt: new Date(Date.now() - 3_600_000),
      startedAt: new Date(Date.now() - 3_600_000),
      finishedAt: new Date(Date.now() - 1_800_000),
      attempts: 1,
    },
  });
  const stored = await runRow(legacy.id);
  assert.equal(stored.sourceIpMeasured, null, "an old row has no measured address");
  assert.equal(stored.sourceIpMeasuredAt, null);
  assert.equal(stored.requestLogSummary, null, "nor a request log");

  const { Client } = await import("../support/http.mjs");
  const client = new Client();
  await client.loginAs(customer.user.email);
  const text = await runPageText(client, legacy.id);
  assert.ok(text.includes("Measured source: not measured."), "null is shown as not measured");

  const admin = await adminClient();
  const runFile = await admin.get(`/admin/runs/${legacy.id}`);
  assert.equal(runFile.status, 200, "the staff run file opens");
});
