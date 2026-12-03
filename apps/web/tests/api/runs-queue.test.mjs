// The waiting line (contract D14): first in, first out, a position and an estimate
// for every customer, and a claim that hands each run to exactly one worker.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { disconnect, prisma } from "../support/db.mjs";
import { Client, waitForApp } from "../support/http.mjs";
import {
  PRICE,
  cancelAsCustomer,
  closeRuns,
  createWorker,
  drainQueue,
  feed,
  mustQueue,
  removeWorker,
  runCustomer,
  seededWorker,
  sleep,
  waitFor,
} from "../support/runs.mjs";

const worker = seededWorker();
const created = [];
const extraWorkers = [];

before(async () => {
  await waitForApp();
});

after(async () => {
  await closeRuns(created);
  for (const extra of extraWorkers) await removeWorker(extra);
  await disconnect();
});

/** The queue part of the feed, once it shows what we wait for (the snapshot is shared for two seconds). */
async function queueOf(customer, runId, expected) {
  return waitFor(
    async () => {
      const answer = await feed(customer.client, runId);
      const queue = answer.body?.queue;
      if (!expected) return queue ?? { status: answer.body?.status };
      return queue && queue.position === expected.position && queue.total === expected.total ? queue : null;
    },
    { timeoutMs: 15_000, what: `run ${runId} at position ${expected?.position} of ${expected?.total}` },
  );
}

test("four runs of three customers: everyone sees their own place, the worker takes them in order, and the line moves", async () => {
  await drainQueue();
  // A worker that polls is live: only then is there an estimate.
  assert.deepEqual((await worker.claim()).body, { run: null });

  const alice = await runCustomer({ prefix: "runs-q-alice", balanceCents: PRICE.RECON + PRICE.PENTEST });
  const bob = await runCustomer({ prefix: "runs-q-bob" });
  const carol = await runCustomer({ prefix: "runs-q-carol" });
  const a1 = await mustQueue(alice.client, { domainId: alice.domain.id });
  const b1 = await mustQueue(bob.client, { domainId: bob.domain.id });
  const c1 = await mustQueue(carol.client, { domainId: carol.domain.id });
  // The same form twice within half a minute is one run, not two: Alice's second run is another package.
  const a2 = await mustQueue(alice.client, { domainId: alice.domain.id, tier: "PENTEST" });
  created.push(a1, b1, c1, a2);
  assert.equal(new Set([a1, b1, c1, a2]).size, 4);

  const first = await queueOf(alice, a1, { position: 1, total: 4 });
  assert.equal(first.state, "in-line");
  assert.equal(first.workers, 1);
  assert.equal(first.etaText, null, "nothing in front: it starts as soon as the worker takes it");
  const second = await queueOf(bob, b1, { position: 2, total: 4 });
  assert.match(second.etaText, /^\d+(\.5)? (to \d+(\.5)? )?(minutes|hours?)( to \d+(\.5)? (minutes|hours?))?$/, "one run in front: a window");
  await queueOf(carol, c1, { position: 3, total: 4 });
  await queueOf(alice, a2, { position: 4, total: 4 });

  // Nobody sees another customer's run: not the feed, not the page.
  assert.equal((await feed(bob.client, a1)).status, 404);
  assert.equal((await bob.client.fetch(`/assessments/${a1}`)).status, 404);
  assert.equal((await feed(new Client(), a1)).status, 401, "signed out: no feed");

  // First in, first out.
  let claim = await worker.claim();
  assert.equal(claim.body.run?.id, a1);
  await queueOf(bob, b1, { position: 1, total: 3 });
  const bobWaiting = await feed(bob.client, b1);
  assert.ok(bobWaiting.body.queue.etaText, "a run is being worked on in front of Bob: still a window");
  await queueOf(alice, a2, { position: 3, total: 3 });
  assert.equal((await feed(alice.client, a1)).body.queue, null, "a run that started is not in the line");

  // The worker is busy: it gets nothing more until its run ends.
  const busy = await worker.claim();
  assert.deepEqual(busy.body, { run: null, reason: "worker_busy", activeRunIds: [a1] });

  // Bob cancels while he waits: Carol and Alice move up.
  const cancelled = await cancelAsCustomer(bob.client, b1);
  assert.equal(cancelled.status, 303);
  assert.match(cancelled.location, /cancel=done$/);
  await queueOf(carol, c1, { position: 1, total: 2 });
  await queueOf(alice, a2, { position: 2, total: 2 });

  assert.equal((await worker.complete(a1, { status: "FAILED", error: "ended by the queue test" })).status, 200);
  claim = await worker.claim();
  assert.equal(claim.body.run?.id, c1, "Bob's cancelled run is skipped, Carol is next");
  assert.equal((await worker.complete(c1, { status: "FAILED", error: "ended by the queue test" })).status, 200);
  claim = await worker.claim();
  assert.equal(claim.body.run?.id, a2);
  assert.equal((await worker.complete(a2, { status: "FAILED", error: "ended by the queue test" })).status, 200);
  assert.deepEqual((await worker.claim()).body, { run: null });
});

test("a second click on the form does not queue and hold a second run", async () => {
  await drainQueue();
  const customer = await runCustomer({ prefix: "runs-q-twice", balanceCents: 2 * PRICE.RECON });
  const one = await mustQueue(customer.client, { domainId: customer.domain.id });
  const two = await mustQueue(customer.client, { domainId: customer.domain.id });
  created.push(one, two);
  assert.equal(two, one, "the second submit lands on the run of the first");
  assert.equal(await prisma.run.count({ where: { userId: customer.user.id } }), 1);
  assert.equal((await prisma.wallet.findUniqueOrThrow({ where: { userId: customer.user.id } })).heldCents, PRICE.RECON);
  await cancelAsCustomer(customer.client, one);
});

test("twelve claims at once from three workers: every run goes to exactly one of them", async () => {
  await drainQueue();
  const fleet = [];
  for (const egressIp of ["203.0.113.11", "203.0.113.12", "203.0.113.13"]) {
    const extra = await createWorker({ egressIp, capabilities: { maxConcurrentRuns: 4 } });
    extraWorkers.push(extra);
    fleet.push(extra);
  }
  const customers = [];
  for (let index = 0; index < 6; index++) {
    const customer = await runCustomer({ prefix: `runs-q-race${index}` });
    customer.runId = await mustQueue(customer.client, { domainId: customer.domain.id });
    created.push(customer.runId);
    customers.push(customer);
  }
  const wanted = customers.map((customer) => customer.runId);
  await drainQueue({ keepRunIds: wanted });

  const answers = await Promise.all(Array.from({ length: 12 }, (_, index) => fleet[index % 3].claim().then((answer) => ({ answer, by: fleet[index % 3] }))));
  assert.ok(answers.every(({ answer }) => answer.status === 200), "no claim failed");
  const won = answers.filter(({ answer }) => answer.body.run);
  const claimedIds = won.map(({ answer }) => answer.body.run.id);
  assert.equal(new Set(claimedIds).size, claimedIds.length, "no run was handed out twice");
  assert.deepEqual([...claimedIds].sort(), [...wanted].sort(), "and none was left behind while workers were asking");

  const rows = await prisma.run.findMany({ where: { id: { in: wanted } } });
  for (const { answer, by } of won) {
    const row = rows.find((run) => run.id === answer.body.run.id);
    assert.equal(row.status, "RUNNING");
    assert.equal(row.workerId, by.id, "the run belongs to the worker that was told so");
    assert.equal(row.attempts, 1);
    assert.equal(row.egressIp, by.row.egressIp, "and leaves from that worker's address");
  }
  for (const customer of customers) {
    assert.equal(await prisma.notification.count({ where: { userId: customer.user.id, kind: "started" } }), 1, "one start, one notification");
  }
  assert.equal(await prisma.egressAssignment.count({ where: { runId: { in: wanted }, releasedAt: null } }), 6);

  // A worker cannot touch a run that another worker holds.
  const { answer: someone, by: owner } = won[0];
  const stranger = fleet.find((item) => item.id !== owner.id);
  const foreign = someone.body.run.id;
  assert.equal((await stranger.heartbeat(foreign, {})).status, 404);
  assert.equal((await stranger.events(foreign, [{ seq: 1, type: "thought", payload: { text: "not mine" } }])).status, 404);
  assert.equal((await stranger.progress(foreign, { internalCostCents: 400 })).status, 404);
  assert.equal((await stranger.control(foreign)).status, 404);
  assert.equal((await stranger.complete(foreign, { status: "FAILED" })).status, 404);
  assert.equal((await prisma.run.findUniqueOrThrow({ where: { id: foreign } })).status, "RUNNING");

  for (const { answer, by } of won) {
    assert.equal((await by.complete(answer.body.run.id, { status: "FAILED", error: "ended by the queue test" })).status, 200);
  }
  await sleep(200);
  assert.equal(await prisma.egressAssignment.count({ where: { runId: { in: wanted }, releasedAt: null } }), 0, "the addresses are free again");
});
