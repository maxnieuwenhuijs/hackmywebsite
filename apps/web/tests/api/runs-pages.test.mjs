// What the customer reads on the run page: where the scan comes from (never a
// documentation range shown as ours) and one true sentence for every state of a run.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { disconnect, prisma } from "../support/db.mjs";
import { waitForApp } from "../support/http.mjs";
import {
  claimRun,
  closeRuns,
  createWorker,
  drainQueue,
  mustQueue,
  removeWorker,
  runCustomer,
  seededWorker,
  textOf,
  waitFor,
} from "../support/runs.mjs";

const worker = seededWorker();
const created = [];

before(async () => {
  await waitForApp();
});

after(async () => {
  await prisma.abuseFlag.deleteMany({ where: { runId: { in: created }, reason: "runs-pages fixture" } });
  await closeRuns(created);
  await disconnect();
});

const NOTHING_TO_ALLOWLIST =
  "The address range our scans come from is published on the abuse page before the first production assessment starts. Until then there is nothing to allowlist.";

async function view(client, path) {
  const response = await client.get(path);
  const html = await response.text();
  assert.equal(response.status, 200, path);
  return { html, text: textOf(html) };
}

test("the customer is told which range to allowlist, and a documentation range is never shown as ours", async () => {
  await drainQueue();
  const customer = await runCustomer({ prefix: "runs-allow" });

  const form = await view(customer.client, "/assessments/new");
  assert.ok(form.text.includes(NOTHING_TO_ALLOWLIST), "the form says there is no published range yet");
  assert.ok(!form.html.includes("203.0.113"), "the demo pool is not offered as a range to allowlist");

  const runId = await mustQueue(customer.client, { domainId: customer.domain.id });
  created.push(runId);
  const waiting = await view(customer.client, `/assessments/${runId}`);
  assert.ok(waiting.text.includes("Where the scan comes from"));
  assert.ok(waiting.text.includes(NOTHING_TO_ALLOWLIST));

  // The seeded worker sends from the demo pool, a documentation range.
  const claim = await claimRun(worker, runId);
  assert.equal(claim.egress.range, "203.0.113.0/28");
  const demo = await view(customer.client, `/assessments/${runId}`);
  assert.ok(demo.text.includes(NOTHING_TO_ALLOWLIST), "a documentation range is not presented as ours");
  assert.ok(!demo.html.includes("203.0.113"), "and its addresses appear nowhere on the customer's page");
  const started = await prisma.notification.findFirstOrThrow({ where: { userId: customer.user.id, kind: "started" } });
  assert.ok(!started.body.includes("originate") && !started.body.includes("203.0.113"), "the start notice does not name it either");

  // A run that leaves from a range of our own names that range and its address.
  await prisma.run.update({ where: { id: runId }, data: { egressIp: "198.18.7.10", egressRange: "198.18.7.8/29" } });
  const real = await view(customer.client, `/assessments/${runId}`);
  assert.match(
    real.text,
    /198\.18\.7\.8\/29\s+lan\s+This run uses\s*198\.18\.7\.10\s*\.\s+shield\s+Allowlist these addresses at your firewall or WAF\./,
  );
  assert.ok(!real.text.includes("nothing to allowlist"));

  await prisma.run.update({ where: { id: runId }, data: { egressIp: claim.egress.ip, egressRange: claim.egress.range } });
  assert.equal((await worker.complete(runId, { status: "FAILED", error: "allowlist fixture" })).status, 200);
});

test("an address of ours is shown by its name in DNS, with the number under it", async () => {
  await drainQueue();
  const pool = await prisma.egressPool.create({
    data: { cidr: "198.18.7.20/32", region: "EU", provider: "runs-pages fixture", status: "ACTIVE", ptr: "scan01.e2e.test" },
  });
  const named = await createWorker({ egressIp: "198.18.7.20", egressRange: pool.cidr });
  try {
    const customer = await runCustomer({ prefix: "runs-named" });
    const SOURCE = /dns\s+scan01\.e2e\.test\s+198\.18\.7\.20\s+shield\s+Allowlist this address at your firewall or WAF\./;
    const form = await view(customer.client, "/assessments/new");
    assert.match(form.text, SOURCE, "the order page");

    const runId = await mustQueue(customer.client, { domainId: customer.domain.id });
    created.push(runId);
    const claim = await claimRun(named, runId);
    assert.deepEqual(claim.egress, { ip: "198.18.7.20", range: "198.18.7.20/32", region: "EU" }, "the worker is told its address as before");

    const started = await prisma.notification.findFirstOrThrow({ where: { userId: customer.user.id, kind: "started" } });
    assert.match(
      started.body,
      / Our scans for this run originate from scan01\.e2e\.test \(198\.18\.7\.20\)\. Allowlist this address at your firewall or WAF\.$/,
      "the start notice",
    );

    const before = await view(customer.client, `/assessments/${runId}`);
    assert.match(before.text, SOURCE, "the run page");
    assert.match(before.text, /schedule\s+Measured source: not measured\./);
    // One address needs no "/32" behind it, and is not named a second time as the address of this run.
    assert.ok(!before.text.includes("198.18.7.20/32"));
    assert.ok(!before.text.includes("This run uses"));

    assert.equal((await named.heartbeat(runId, { version: "runs-pages-1" })).status, 200);
    const measured = await view(customer.client, `/assessments/${runId}`);
    assert.match(measured.text, /check_circle\s+Measured source: confirmed\./);
    assert.equal((await named.complete(runId, { status: "FAILED", error: "named source fixture" })).status, 200);
  } finally {
    await removeWorker(named);
    await prisma.egressPool.delete({ where: { id: pool.id } });
  }
});

test("the form and the notifications page promise only what the portal does", async () => {
  const customer = await runCustomer({ prefix: "runs-copy" });
  const form = await view(customer.client, "/assessments/new");
  // Every live proof is checked again at the start: a meta tag as much as a DNS record or a file.
  assert.ok(form.text.includes("The proof is checked again when the run starts, so keep the DNS record, file or meta tag in place until the run is done."));
  // Unused budget goes back to the balance, which expires: no promise that it stays.
  assert.ok(form.text.includes("What a run does not use stays on your balance for as long as that credit is valid. The wallet page shows the dates."));
  assert.ok(!form.text.includes("Unused balance stays on your account."));
  assert.ok(form.text.includes("You can follow the run live. We notify you the moment it starts."));

  // Only the final report is for the customer's eyes alone: what the run page shows live is stored readable.
  const noKey = await runCustomer({ prefix: "runs-copy-nokey", key: false });
  const needs = await view(noKey.client, "/assessments/new");
  assert.ok(needs.text.includes("the report passphrase means only you can open the final report."));
  assert.ok(!needs.text.includes("only you can open the result"));

  // A notification never holds a code, and the page says what is announced, inconclusive and passphrase included.
  const notes = await view(customer.client, "/notifications");
  assert.ok(notes.text.includes("Queue updates, briefings and report notices. The messages that matter most also go to your account email. A delivery code is never shown here: it comes by email only."));
  assert.ok(!notes.text.includes("briefings and delivery codes"));
  assert.ok(
    notes.text.includes(
      "You also hear from us when a run fails, ends without a usable result or is cancelled, and when it cannot start because a domain needs to be verified again or a report passphrase is missing.",
    ),
  );
});

test("the run page has one true sentence for every state of a run, and offers only what is possible in it", async () => {
  await drainQueue();
  const customer = await runCustomer({ prefix: "runs-states" });
  const runId = await mustQueue(customer.client, { domainId: customer.domain.id });
  created.push(runId);
  const path = `/assessments/${runId}`;
  const soon = new Date(Date.now() + 10 * 60_000);
  const held = { workerId: null, heartbeatAt: new Date(), leaseExpiresAt: soon };
  const closed = { finishedAt: new Date(), leaseExpiresAt: null, stopRequestedAt: null, stopReason: null };
  const NO_CHARGE = "Nothing was charged and the hold is back on your balance.";

  // [what the row says, the sentence, what the page offers]
  const states = [
    [
      { status: "QUEUED" },
      "Waiting for a worker. You will get a notification when it starts.",
      { has: ["Position 1 of", "Cancel assessment", "This run has not started. Cancelling it costs nothing and the full hold goes back to your balance.", "held while the run is open", "nothing yet"], lacks: ["Run again?", "Stop assessment"] },
    ],
    [
      { status: "PENDING_VERIFICATION" },
      "This run waits for a new ownership proof of its domain. Verify the domain again and it takes its place in the queue back.",
      { has: ["Verify the domain again", "Cancel assessment"], lacks: ["Position 1 of", "Run again?"] },
    ],
    [
      // A Quick scan holds €249.00: €49.80 used is 20% of it.
      { status: "RUNNING", ...held, chargedCents: 4980, internalCostCents: 399 },
      "The swarm is running. Progress updates appear below as the test goes on.",
      { has: ["Stop assessment", "The work done so far is charged (€49.80 at this moment) and the rest of the hold is released.", "used so far", "20% of cap", "No findings yet. The list fills as the swarm reports them.", "The evidence is in the sealed final report."], lacks: ["Run again?", "Cancel assessment", "Position 1 of", "Titles only"] },
    ],
    [
      { status: "RUNNING", ...held, stopRequestedAt: new Date(), stopReason: "[cancel] Cancelled by the customer", stopActor: `customer:${customer.user.email}` },
      "A stop was requested. The worker is told to stop and the run ends within ten minutes.",
      { has: ["Need to stop?", "A stop was requested at"], lacks: ["Stop assessment", "Run again?"] },
    ],
    [
      { status: "RUNNING", ...held, stopRequestedAt: new Date(), stopReason: "[kill] Stopped by staff", stopActor: "admin:someone@hackmywebsite.test" },
      "A stop was requested. The worker is told to stop and the run ends within ten minutes.",
      { has: ["This run is being stopped at"], lacks: ["Stop assessment", "Stopped by staff", "someone@hackmywebsite.test"] },
    ],
    [
      // A pause for a review is not an ending: the run goes back to the queue.
      { status: "RUNNING", ...held, stopRequestedAt: new Date(), stopReason: "[hold] Waiting for the provider", stopActor: "admin:someone@hackmywebsite.test" },
      "This run is being paused for a review by our abuse desk. The scanner is told to stop, and the run waits in the queue until the review is closed. The interrupted attempt is not charged.",
      { has: ["This run is being paused for a review at", "It goes back to the queue as soon as the worker confirms"], lacks: ["Stop assessment", "ends within ten minutes", "Waiting for the provider", "someone@hackmywebsite.test"] },
    ],
    [
      { status: "RUNNING", ...held, stopRequestedAt: new Date(), stopReason: "[stall] No progress from the worker.", stopActor: "system" },
      "The scanner showed no progress and is told to stop. The run goes back to the queue and is tried again. The interrupted attempt is not charged.",
      { has: ["The scanner was told to stop and start over at", "It goes back to the queue as soon as the worker confirms"], lacks: ["Stop assessment", "ends within ten minutes"] },
    ],
    [
      { status: "RUNNING", ...held, stopRequestedAt: new Date(), stopReason: "[timeout] The run passed its time limit.", stopActor: "system" },
      "This run passed its time limit and is told to stop. If the scanner hands in a report in time you get a partial result, otherwise the run ends at no charge.",
      { has: ["This run is being stopped at", "It ends as soon as the worker confirms"], lacks: ["Stop assessment"] },
    ],
    [
      { status: "REPORTING", ...held, stopRequestedAt: null, stopReason: null, stopActor: null },
      "The scan is done. The findings are checked against the evidence and the report is written and sealed to your key.",
      { has: ["Stop assessment", "The report will be sealed and delivered after the run completes."], lacks: ["Run again?"] },
    ],
    [
      { status: "COMPLETE", ...closed, chargedCents: 2500 },
      "The final report is sealed. A code and a link to open it were sent to you by email.",
      { has: ["Run again?", "final amount", "hold released", "€25.00", "Final report"], lacks: ["Need to stop?"] },
    ],
    [
      { status: "PARTIAL", ...closed, chargedCents: 2500 },
      "The run ended early with a partial result. The report covers what was tested. It is sealed, and a code and a link to open it were sent to you by email.",
      { has: ["Run again?"], lacks: ["Need to stop?"] },
    ],
    [
      { status: "CANCELLED", ...closed, chargedCents: 1250 },
      "The run was cancelled. The work done before the stop was charged and the rest of the hold is back on your balance.",
      { has: ["Run again?", "€12.50", "This run ended without a report."], lacks: ["Need to stop?", NO_CHARGE, "Open sealed report"] },
    ],
    [
      { status: "CANCELLED", ...closed, chargedCents: 0 },
      `The run was cancelled. ${NO_CHARGE}`,
      { has: ["Run again?", "€0.00"], lacks: ["Need to stop?"] },
    ],
    [
      { status: "FAILED", ...closed, chargedCents: 0 },
      `The run ended before a report could be sealed. ${NO_CHARGE}`,
      { has: ["Run again?", "This run ended without a report.", "No findings were recorded for this run."], lacks: ["Need to stop?", "Open sealed report", "Email me a new code"] },
    ],
    [
      { status: "INCONCLUSIVE", ...closed, chargedCents: 0 },
      `The run ended without a usable result. ${NO_CHARGE}`,
      { has: ["Run again?"], lacks: ["Need to stop?"] },
    ],
  ];

  // A parked run has a domain without a valid proof. With a valid one, the runs job (which any
  // suite may trigger) would rightly put the run back in the line in the middle of this test.
  const proof = (valid) =>
    prisma.domain.update({
      where: { id: customer.domain.id },
      data: valid ? { status: "VERIFIED", expiresAt: new Date(Date.now() + 90 * 24 * 60 * 60_000) } : { status: "EXPIRED", expiresAt: new Date(Date.now() - 60_000) },
    });

  for (const [data, sentence, offers] of states) {
    await proof(data.status !== "PENDING_VERIFICATION");
    await prisma.run.update({ where: { id: runId }, data });
    const label = `${data.status}${data.stopReason ? ` ${data.stopReason}` : ""}`;
    const page = await view(customer.client, path);
    assert.ok(page.text.includes(sentence), `${label}: ${sentence}`);
    for (const expected of offers.has) assert.ok(page.text.includes(expected), `${label} shows: ${expected}`);
    for (const absent of offers.lacks) assert.ok(!page.text.includes(absent), `${label} does not show: ${absent}`);
    const others = states.map(([, other]) => other).filter((other) => other !== sentence && !sentence.includes(other) && !other.includes(sentence));
    for (const other of others) assert.ok(!page.text.includes(other), `${label} does not also say: ${other}`);
    // The list of assessments shows the same state.
    const list = await view(customer.client, "/assessments");
    assert.ok(list.text.includes(data.status.replaceAll("_", " ")), `${label} in the list`);
  }

  // A run that waits for its second start is not promised a start message: that one is sent once.
  await proof(true);
  await prisma.run.update({ where: { id: runId }, data: { status: "QUEUED", finishedAt: null, chargedCents: 0, internalCostCents: 0, attempts: 1 } });
  const again = await view(customer.client, path);
  assert.ok(again.text.includes("Waiting for a worker. The run was interrupted and starts again from the beginning when it is its turn."));
  assert.ok(!again.text.includes("You will get a notification when it starts."));
  await prisma.run.update({ where: { id: runId }, data: { attempts: 0 } });
  assert.ok((await view(customer.client, path)).text.includes("Waiting for a worker. You will get a notification when it starts."));

  // A run that is held for review says so, and still says nothing about who or why.
  await prisma.run.update({ where: { id: runId }, data: { status: "QUEUED", finishedAt: null, chargedCents: 0, internalCostCents: 0 } });
  await prisma.abuseFlag.create({ data: { runId, reason: "runs-pages fixture", note: "Internal note that is not for the customer", status: "open", createdBy: "admin:someone@hackmywebsite.test" } });
  const paused = await waitFor(
    async () => {
      const page = await view(customer.client, path);
      return page.text.includes("This run is paused for a review by our abuse desk. It keeps its hold and is not charged while it waits.") ? page : null;
    },
    { what: "the page of a held run" },
  );
  assert.ok(!paused.text.includes("Position 1 of"), "a held run has no place in the line");
  assert.ok(!paused.html.includes("Internal note that is not for the customer") && !paused.html.includes("someone@hackmywebsite.test"));
  assert.ok(!paused.text.includes("Waiting for a worker."));
  await prisma.abuseFlag.deleteMany({ where: { runId } });
});
