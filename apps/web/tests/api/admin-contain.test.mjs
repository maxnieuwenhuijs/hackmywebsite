// Containment from the abuse desk (contract D9, D18, D19 and docs/ABUSE-RESPONSE.md
// step 5), taken through HTTP as a signed-in admin: stop the run of a ticket, stop every
// run on an address, place a hold and release or reject it. With it came two support
// functions: a new delivery code for the owner of a sealed report, and the signal when
// a recipient reports our mail as spam.
//
// No worker claims anything here. Runs are fixtures written to the database. A fixture
// that other suites could sweep out of the global queue is checked before it is
// asserted on, and its scenario is arranged again when that happened.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { addBalance, createCustomer, createSealedReport, createUserKey, unique, uniqueHost } from "../support/factories.mjs";
import { Client, waitForApp } from "../support/http.mjs";
import { matchFrom, waitForMail } from "../support/mail.mjs";
import {
  adminClient,
  assertUndisturbed,
  captureForms,
  createAuthorizedRun,
  createFixturePool,
  createOpenRun,
  customerClient,
  formsIn,
  getPage,
  pickForm,
  replayForm,
  undisturbed,
} from "../support/admin.mjs";

const ADMIN_ACTOR = `admin:${TEST.adminEmail}`;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const STAMP = String.raw`\d{2} \w{3} \d{4}, \d{2}:\d{2} UTC`;

let admin;
let pool;
const tag = unique("contain");
const cleanup = [];
const ticketIds = [];
const flagIds = [];

before(async () => {
  await waitForApp();
  admin = await adminClient();
  pool = await createFixturePool({ prefix: 28, status: "OFFLINE" });
});

after(async () => {
  for (const task of cleanup.reverse()) await task().catch((error) => console.error("cleanup failed", error));
  const tickets = await prisma.abuseTicket.findMany({ where: { OR: [{ id: { in: ticketIds } }, { sender: { contains: tag } }] }, select: { id: true, reference: true } });
  const flags = await prisma.abuseFlag.findMany({
    where: { OR: [{ id: { in: flagIds } }, { ticketId: { in: tickets.map((ticket) => ticket.id) } }, { reason: { contains: tag } }] },
    select: { id: true, host: true },
  });
  await prisma.auditLog.deleteMany({
    where: {
      OR: [
        { target: { in: tickets.map((ticket) => `abuse:${ticket.reference}`) } },
        { target: { in: flags.filter((flag) => flag.host).map((flag) => `host:${flag.host}`) } },
        { target: { in: Array.from({ length: 16 }, (_, n) => `ip:${address(n)}`) } },
      ],
    },
  });
  await prisma.abuseFlag.deleteMany({ where: { id: { in: flags.map((flag) => flag.id) } } });
  await prisma.abuseTicket.deleteMany({ where: { id: { in: tickets.map((ticket) => ticket.id) } } });
  await prisma.egressIpState.deleteMany({ where: { poolId: pool.id } });
  await prisma.egressPool.deleteMany({ where: { id: pool.id } });
  await disconnect();
});

/** The n-th address of the fixture pool (a documentation range). */
const address = (n) => pool.cidr.split("/")[0].replace(/\d+$/, (last) => String(Number(last) + n));
const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const near = (date, from) => Boolean(date) && date.getTime() >= from - 5_000 && date.getTime() <= Date.now() + 5_000;

async function page(path) {
  const { status, html } = await getPage(admin, path);
  // React separates adjacent text nodes with empty comments. Strip them so text can be matched as a reader sees it.
  return { status, html: html.replaceAll("<!-- -->", "") };
}

/** One section of a page by its id: the part staff are looking at after an action. */
const section = (html, id) => html.match(new RegExp(`<section id="${id}"[\\s\\S]*?</section>`))?.[0] || "";

/** What a reader sees: tags out, entities back, white space folded. */
const text = (html) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replaceAll("&#x27;", "'")
    .replaceAll("&#39;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&")
    .replace(/\s+/g, " ")
    .replace(/ ([.,:;])/g, "$1");

async function arrangeTicket(data = {}) {
  const ticket = await prisma.abuseTicket.create({
    data: {
      reference: `AB-C-${unique("t")}`.toUpperCase(),
      receivedAt: new Date(),
      channel: "email",
      sender: `soc-${tag}@reporter.e2e.test`,
      deadlineAt: new Date(Date.now() + 24 * HOUR),
      nature: "scan",
      createdBy: "admin:fixture",
      ...data,
    },
  });
  ticketIds.push(ticket.id);
  return ticket;
}

const fresh = (id) => prisma.abuseTicket.findUniqueOrThrow({ where: { id } });
const runRow = (id) => prisma.run.findUniqueOrThrow({ where: { id } });
const walletOf = (userId) => prisma.wallet.findUniqueOrThrow({ where: { userId } });
const timeline = (reference) => prisma.auditLog.findMany({ where: { target: `abuse:${reference}` }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
const reasonFor = (words) => `${words} ${tag}`;

// ---------------------------------------------------------------------------
// Stop this run
// ---------------------------------------------------------------------------

test("stopping a run that waits cancels it at once at no cost, and the ticket gets the time and the words", async () => {
  const { customer, run, host, cleanup: drop } = await createOpenRun({ status: "PENDING_VERIFICATION" });
  cleanup.push(drop);
  const ticket = await arrangeTicket({ runId: run.id, userId: customer.user.id, target: host });
  const path = `/admin/abuse/${ticket.id}`;

  const before = await page(path);
  assert.equal(before.status, 200);
  const contain = section(before.html, "contain");
  assert.match(contain, /data-run-open="true"/);
  assert.match(contain, /data-charge="none"/);
  assert.match(text(contain), /It has not started\. A stop cancels it at once and costs the customer nothing\./);
  assert.ok(!/stopped on the\s+Runs page/.test(text(before.html)), "staff are no longer sent to another page to stop a run");

  const form = pickForm(await captureForms(admin, path), "Stop this run");
  const noTick = await replayForm(admin, form, { reason: reasonFor("The owner did not order this test") });
  assert.match(noTick.location || "", /\?error=confirm&step=contain#contain$/);
  const noReason = await replayForm(admin, form, { reason: "too short", confirm: true });
  assert.match(noReason.location || "", /\?error=reason&step=contain#contain$/);
  assert.equal((await runRow(run.id)).status, "PENDING_VERIFICATION", "nothing happens without a reason and a tick");
  assert.equal((await fresh(ticket.id)).runStoppedAt, null);

  const started = Date.now();
  const stopped = await replayForm(admin, form, { reason: reasonFor("The owner did not order this test"), confirm: true });
  assert.equal(stopped.status, 303);
  assert.match(stopped.location || "", new RegExp(`^/admin/abuse/${ticket.id}\\?ok=stop-cancelled&charge=none&step=contain#contain$`));

  const ended = await runRow(run.id);
  assert.equal(ended.status, "CANCELLED");
  assert.equal(ended.chargedCents, 0);
  assert.ok(ended.finishedAt);
  assert.equal(ended.stopActor, ADMIN_ACTOR);
  assert.match(ended.stopReason, new RegExp(`^\\[kill[^\\]]*\\] Abuse ticket ${ticket.reference}: The owner did not order this test`), "the run carries the ticket and the reason");
  const wallet = await walletOf(customer.user.id);
  assert.equal(wallet.heldCents, 0, "the hold is released");
  assert.equal(wallet.balanceCents, 20_000, "and nothing is charged");

  // The stop time, the words and the audit row are written in the same request.
  const state = await fresh(ticket.id);
  assert.ok(near(state.runStoppedAt, started), "the stop time is on the ticket");
  assert.match(
    state.actionTaken,
    new RegExp(`^\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2} UTC: stop for run ${run.id} \\(${escape(host)}\\)\\. The run was waiting and is cancelled\\. It had not started, so it costs the customer nothing\\.$`),
  );
  const rows = await timeline(ticket.reference);
  const row = rows.find((entry) => entry.action === "abuse.ticket.stop_run");
  assert.ok(row, "the stop is on the ticket's timeline");
  assert.equal(row.actor, ADMIN_ACTOR);
  assert.equal(row.meta.runId, run.id);
  assert.deepEqual(row.meta.runs, [{ runId: run.id, result: "cancelled", charge: "none" }]);
  assert.match(row.meta.reason, /The owner did not order this test/);
  const kill = await prisma.auditLog.findFirst({ where: { action: "run.kill", target: `run:${run.id}` } });
  assert.equal(kill.actor, ADMIN_ACTOR, "the kill switch wrote its own row");
  assert.equal(kill.meta.ticketId, ticket.id);
  assert.deepEqual(kill.meta.stopped, [run.id]);

  // The outcome is said in plain words, in the step staff are looking at.
  const shown = await page(stopped.location.replace(/#.*$/, ""));
  const containAfter = section(shown.html, "contain");
  assert.match(containAfter, /data-notice="ok"/);
  assert.match(text(containAfter), /The run was waiting and is cancelled\. It had not started, so it costs the customer nothing\./);
  assert.match(text(shown.html), new RegExp(`Run stopped ${STAMP}`), "the chip on the ticket");
  assert.match(text(containAfter), /The run has ended\. There is nothing left to stop\./);
  assert.ok(!containAfter.includes("Stop this run"), "there is no stop button for a run that is over");
  assert.match(containAfter, /data-action-taken="true"/);
  assert.match(shown.html, /data-timeline="abuse\.ticket\.stop_run"/);

  // A second click from a stale page: nothing to stop, and the first stop time stays.
  const again = await replayForm(admin, form, { reason: reasonFor("Second click on a stale page"), confirm: true });
  assert.match(again.location || "", /\?ok=stop-not-active&step=contain#contain$/);
  assert.equal((await fresh(ticket.id)).runStoppedAt.getTime(), state.runStoppedAt.getTime());
  assert.match(text(section((await page(again.location.replace(/#.*$/, ""))).html, "contain")), /The run was not active any more\. There was nothing to stop\./);

  // A ticket without a run, and a closed ticket.
  const bare = await arrangeTicket();
  assert.match((await replayForm(admin, form, { id: bare.id, reason: reasonFor("No run is linked here"), confirm: true })).location || "", new RegExp(`/admin/abuse/${bare.id}\\?error=no-run&step=contain#contain$`));
  await prisma.abuseTicket.update({ where: { id: ticket.id }, data: { status: "closed", resolution: "incident", resolvedAt: new Date(), closedBy: "x" } });
  assert.match((await replayForm(admin, form, { reason: reasonFor("The ticket is closed"), confirm: true })).location || "", /\?error=closed$/);
});

test("stopping a run that is being worked on without a valid authorization orders the stop and waives the charge", async () => {
  await undisturbed(async (track) => {
    const ip = address(1);
    const fixture = track(await createOpenRun({ status: "RUNNING", pool, ip, authorize: false, internalCostCents: 300 }));
    const { customer, run, host } = fixture;
    const ticket = await arrangeTicket({ runId: run.id, userId: customer.user.id, target: host, sourceIp: ip });
    const path = `/admin/abuse/${ticket.id}`;

    // One look at the page and the click right after it: suites that claim runs empty the queue all the time.
    const before = await page(path);
    const form = pickForm(formsIn(before.html, path), "Stop this run");
    const started = Date.now();
    const ordered = await replayForm(admin, form, { reason: reasonFor("No authorization for this target"), confirm: true });
    await assertUndisturbed(run.id);
    const contain = section(before.html, "contain");
    assert.match(contain, /data-charge="waived"/, "the page says before the click who pays");
    assert.match(text(contain), /It has ten minutes, then the portal ends the run itself\. No valid authorization is on file for this run right now, so the stop costs the customer nothing\./);
    assert.match(contain, new RegExp(`data-address-run="${run.id}"`), "the run is listed on its source address");
    assert.match(ordered.location || "", /\?ok=stop-stop-requested&charge=waived&step=contain#contain$/);

    const after = await runRow(run.id);
    assert.equal(after.status, "RUNNING", "the worker gets its ten minutes");
    assert.ok(near(after.stopRequestedAt, started));
    assert.match(after.stopReason, new RegExp(`^\\[kill:waived\\] Abuse ticket ${ticket.reference}: No authorization for this target`), "the order waives the charge (D9)");
    assert.equal(after.stopActor, ADMIN_ACTOR);

    const state = await fresh(ticket.id);
    assert.ok(near(state.runStoppedAt, started), "the time of the order is on the ticket");
    assert.match(
      state.actionTaken,
      new RegExp(`stop for run ${run.id} \\(${escape(host)}\\)\\. The worker is told to stop\\. It has ten minutes, then the portal ends the run itself\\. No valid authorization is on file for it, so the customer is not charged\\.$`),
    );
    const row = (await timeline(ticket.reference)).find((entry) => entry.action === "abuse.ticket.stop_run");
    assert.deepEqual(row.meta.runs, [{ runId: run.id, result: "stop-requested", charge: "waived" }]);
    const kill = await prisma.auditLog.findFirst({ where: { action: "run.kill", target: `run:${run.id}` } });
    assert.equal(kill.meta.waived, true);
    assert.equal(kill.meta.ticketId, ticket.id);
    assert.ok(await prisma.auditLog.findFirst({ where: { action: "run.stop", target: `run:${run.id}`, actor: ADMIN_ACTOR } }));

    const shown = await page(ordered.location.replace(/#.*$/, ""));
    const containAfter = section(shown.html, "contain");
    assert.match(text(containAfter), /The worker is told to stop\. It has ten minutes, then the portal ends the run itself\. No valid authorization is on file for it, so the customer is not charged\./);
    assert.match(containAfter, /data-stop-order="kill"/);
    assert.match(
      text(containAfter),
      new RegExp(`A stop was ordered ${STAMP} by ${escape(ADMIN_ACTOR)}: a stop by our team\\. The worker has until ${STAMP}\\. Then the portal ends the run itself\\. The customer is not charged\\.`),
    );
    assert.match(text(shown.html), new RegExp(`Stop ordered ${STAMP}`), "an order is not called a stopped run");
    assert.ok(!new RegExp(`Run stopped ${STAMP}`).test(text(shown.html)), "not while the run is still open");
    assert.ok(!containAfter.includes(">Stop this run<"), "the order is given, there is nothing to click again");

    // A second click from the page as it was: the first order stands, its clock keeps running.
    const again = await replayForm(admin, form, { reason: reasonFor("Asked again from a stale page"), confirm: true });
    await assertUndisturbed(run.id);
    assert.match(again.location || "", /\?ok=stop-already-requested&charge=waived&step=contain#contain$/);
    assert.equal((await runRow(run.id)).stopRequestedAt.getTime(), after.stopRequestedAt.getTime());
    assert.equal((await fresh(ticket.id)).runStoppedAt.getTime(), state.runStoppedAt.getTime());
    assert.match(
      text(section((await page(again.location.replace(/#.*$/, ""))).html, "contain")),
      /A stop was already ordered for this run\. The first order's ten minutes keep running\. No valid authorization is on file for it, so the customer is not charged\./,
    );
    const wallet = await walletOf(customer.user.id);
    assert.equal(wallet.balanceCents, 20_000, "nothing is charged while the order runs");
  });
});

test("an authorized run pays for the work done until the stop, an unauthorized one pays nothing, and a run nobody holds ends at once", async () => {
  // Internal cost 100 cents is charged as 100 x 12.5 = €12.50, under the €50 cap (D9): a run stopped while running is metered.
  for (const scene of [
    { authorize: true, internalCostCents: 100, result: "ended", charge: "metered", charged: 1_250 },
    { authorize: false, internalCostCents: 300, result: "ended", charge: "waived", charged: 0 },
  ]) {
    await undisturbed(async (track) => {
      const fixture = track(await createOpenRun({ status: "RUNNING", pool, ip: address(2), authorize: scene.authorize, internalCostCents: scene.internalCostCents }));
      const { customer, run, host } = fixture;
      const ticket = await arrangeTicket({ runId: run.id, userId: customer.user.id, target: host });
      const path = `/admin/abuse/${ticket.id}`;
      const before = await page(path);
      const form = pickForm(formsIn(before.html, path), "Stop this run");

      // The worker went away: its lease ran out a minute ago. Nobody is left to obey a stop order.
      await prisma.run.update({ where: { id: run.id }, data: { leaseExpiresAt: new Date(Date.now() - MINUTE) } });
      const stopped = await replayForm(admin, form, { reason: reasonFor("The provider asks us to stop this traffic"), confirm: true });
      await assertUndisturbed(run.id);
      const contain = section(before.html, "contain");
      assert.match(contain, new RegExp(`data-charge="${scene.charge}"`));
      if (scene.authorize) {
        assert.match(text(contain), /A valid authorization is on file, so the customer pays for the work done until the stop and the rest of the hold on the balance is released\./);
      }
      assert.match(stopped.location || "", new RegExp(`\\?ok=stop-${scene.result}&charge=${scene.charge}&step=contain#contain$`));

      const ended = await runRow(run.id);
      assert.equal(ended.status, "CANCELLED", "the portal ended the run itself");
      assert.equal(ended.chargedCents, scene.charged);
      const wallet = await walletOf(customer.user.id);
      assert.equal(wallet.heldCents, 0, "the hold is released");
      assert.equal(wallet.balanceCents, 20_000 - scene.charged);

      const state = await fresh(ticket.id);
      assert.ok(state.runStoppedAt);
      assert.match(
        state.actionTaken,
        scene.authorize
          ? /The run was being worked on and has ended already\. Its authorization is on file, so the work done until the stop is charged and the rest of the hold is released\.$/
          : /The run was being worked on and has ended already\. No valid authorization is on file for it, so the customer is not charged\.$/,
      );
      const row = (await timeline(ticket.reference)).find((entry) => entry.action === "abuse.ticket.stop_run");
      assert.deepEqual(row.meta.runs, [{ runId: run.id, result: scene.result, charge: scene.charge }]);
      assert.equal((await prisma.auditLog.findFirst({ where: { action: "run.kill", target: `run:${run.id}` } })).meta.waived, !scene.authorize);
      const shown = text(section((await page(stopped.location.replace(/#.*$/, ""))).html, "contain"));
      assert.match(shown, scene.authorize ? /Its authorization is on file, so the work done until the stop is charged/ : /so the customer is not charged\./);
    });
  }
});

// ---------------------------------------------------------------------------
// Stop every run on this address
// ---------------------------------------------------------------------------

test("stopping every run on an address orders each of them to stop, and each is judged on its own record", async () => {
  await undisturbed(async (track) => {
    const ip = address(3);
    const authorized = track(await createOpenRun({ status: "RUNNING", pool, ip, authorize: true }));
    const unauthorized = track(await createOpenRun({ status: "RUNNING", pool, ip, authorize: false }));
    const elsewhere = track(await createOpenRun({ status: "RUNNING", pool, ip: address(4), authorize: false }));
    const all = [authorized.run.id, unauthorized.run.id, elsewhere.run.id];
    const ticket = await arrangeTicket({ sourceIp: ip });
    const path = `/admin/abuse/${ticket.id}`;
    // One look at the page and the click right after it: suites that claim runs empty the queue all the time.
    const before = await page(path);
    const form = pickForm(formsIn(before.html, path), "Each run is judged on its own record");
    const started = Date.now();
    const done = await replayForm(admin, form, { reason: reasonFor("Attack traffic reported from this address"), confirm: true });
    await assertUndisturbed(...all);
    const contain = section(before.html, "contain");
    assert.deepEqual([...contain.matchAll(/data-address-run="([^"]+)"/g)].map((match) => match[1]).sort(), [authorized.run.id, unauthorized.run.id].sort(), "the runs on this address, and no other");
    assert.match(text(contain), /No run is linked yet\./, "the address can be stopped before the run is found");
    assert.match(text(contain), /Each run is judged on its own record\./);
    assert.match(
      text(contain),
      /Quarantine keeps new runs off this address\. It does not stop a run that is already on it: that is what the button below is for\./,
      "next to the button: quarantine does not stop a run in progress",
    );
    assert.ok(form.html.includes(`Stop 2 runs on ${ip}. A stopped run does not start again.`), "the tick names what is stopped");
    assert.match(done.location || "", /\?ok=stop-address&n=2&step=contain#contain$/);

    const paying = await runRow(authorized.run.id);
    const free = await runRow(unauthorized.run.id);
    assert.ok(near(paying.stopRequestedAt, started));
    assert.ok(near(free.stopRequestedAt, started));
    assert.match(paying.stopReason, /^\[kill\] Abuse ticket /, "the authorized run is charged for the work done");
    assert.match(free.stopReason, /^\[kill:waived\] Abuse ticket /, "the run without a record costs nothing");
    assert.equal((await runRow(elsewhere.run.id)).stopRequestedAt, null, "a run on another address is left alone");

    const state = await fresh(ticket.id);
    assert.ok(near(state.runStoppedAt, started));
    assert.match(state.actionTaken, new RegExp(`stop for run ${authorized.run.id} \\([^)]+\\)\\. The worker is told to stop\\.[^\\n]*Its authorization is on file, so the work done until the stop is charged`));
    assert.match(state.actionTaken, new RegExp(`stop for run ${unauthorized.run.id} \\([^)]+\\)\\. The worker is told to stop\\.[^\\n]*No valid authorization is on file for it, so the customer is not charged\\.`));
    const row = (await timeline(ticket.reference)).find((entry) => entry.action === "abuse.ticket.stop_address");
    assert.equal(row.actor, ADMIN_ACTOR);
    assert.equal(row.meta.ip, ip);
    assert.deepEqual(
      [...row.meta.runs].sort((a, b) => a.runId.localeCompare(b.runId)),
      [
        { runId: authorized.run.id, result: "stop-requested", charge: "metered" },
        { runId: unauthorized.run.id, result: "stop-requested", charge: "waived" },
      ].sort((a, b) => a.runId.localeCompare(b.runId)),
    );
    const byAddress = await prisma.auditLog.findFirst({ where: { action: "run.kill", target: `ip:${ip}` }, orderBy: { createdAt: "desc" } });
    assert.ok(byAddress, "the kill switch was thrown for the address as a whole");
    assert.equal(byAddress.meta.ticketId, ticket.id);
    assert.deepEqual([...byAddress.meta.stopped].sort(), [authorized.run.id, unauthorized.run.id].sort());

    const shown = text(section((await page(done.location.replace(/#.*$/, ""))).html, "contain"));
    assert.match(shown, /The stop order covered 2 runs on this address\. What happened to each one is listed under "Action taken" below\./);
    assert.match(shown, /stop ordered/);

    // Not without the tick, not for an address without an open run, not for a ticket without an address.
    assert.match((await replayForm(admin, form, { reason: reasonFor("Attack traffic reported from this address") })).location || "", /\?error=confirm&step=contain#contain$/);
    const quiet = await arrangeTicket({ sourceIp: address(5) });
    const none = await replayForm(admin, form, { id: quiet.id, reason: reasonFor("Nothing runs on this address"), confirm: true });
    assert.match(none.location || "", new RegExp(`/admin/abuse/${quiet.id}\\?ok=stop-address-none&step=contain#contain$`));
    assert.equal((await fresh(quiet.id)).runStoppedAt, null, "no stop time when nothing was stopped");
    assert.equal((await timeline(quiet.reference)).length, 0);
    const noAddress = await arrangeTicket();
    assert.match((await replayForm(admin, form, { id: noAddress.id, reason: reasonFor("This ticket has no address"), confirm: true })).location || "", /\?error=no-ip&step=contain#contain$/);
  });
});

// ---------------------------------------------------------------------------
// Holds
// ---------------------------------------------------------------------------

const holdForm = (forms, flagId, decision) =>
  pickForm(forms, (item) => item.fields.some(([name, value]) => name === "flagId" && value === flagId) && item.fields.some(([name, value]) => name === "decision" && value === decision));

test("a hold placed from a ticket covers the customer, shows wherever staff look, and rejecting it stops the waiting run at no charge", async () => {
  await undisturbed(async (track) => {
    // The ticket is about a finished run. The customer has another run waiting.
    const from = new Date(Date.now() - 6 * HOUR);
    const finished = track(await createAuthorizedRun({ pool, ip: address(6), from, to: new Date(from.getTime() + HOUR) }));
    const { customer, host } = finished;
    await addBalance(customer.user.id, 20_000);
    const ticket = await arrangeTicket({ runId: finished.run.id, userId: customer.user.id, target: host, sourceIp: address(6) });
    const path = `/admin/abuse/${ticket.id}`;
    const before = await page(path);
    const contain = section(before.html, "contain");
    assert.match(contain, /data-open-holds="0"/);
    assert.match(text(contain), /No open hold covers this run, this customer or this target\./);
    const place = pickForm(await captureForms(admin, path), (item) => item.fields.some(([name]) => name === "scope") && item.fields.some(([name, value]) => name === "ticketId" && value === ticket.id));
    assert.ok(place.html.includes(`Every run of ${customer.user.email}`), "the customer is offered as what the hold covers");
    assert.ok(place.html.includes(`Every run against ${host}, from any customer`));
    assert.ok(!place.html.includes("This run only"), "a finished run is not offered: a hold on it would do nothing");

    const why = reasonFor("The owner of the target disputes the test");
    assert.match((await replayForm(admin, place, { scope: "customer", reason: why })).location || "", /\?error=confirm&step=contain#contain$/);
    assert.match((await replayForm(admin, place, { scope: "customer", reason: "short", confirm: true })).location || "", /\?error=reason&step=contain#contain$/);
    assert.match((await replayForm(admin, place, { scope: "everything", reason: why, confirm: true })).location || "", /\?error=hold-scope&step=contain#contain$/);
    assert.equal(await prisma.abuseFlag.count({ where: { ticketId: ticket.id } }), 0);

    const placed = await replayForm(admin, place, { scope: "customer", reason: why, confirm: true });
    assert.match(placed.location || "", /\?ok=hold-placed&step=contain#contain$/);
    const flag = await prisma.abuseFlag.findFirstOrThrow({ where: { ticketId: ticket.id } });
    flagIds.push(flag.id);
    assert.equal(flag.status, "open");
    assert.equal(flag.userId, customer.user.id);
    assert.equal(flag.runId, null);
    assert.equal(flag.host, null);
    assert.equal(flag.reason, why);
    assert.equal(flag.createdBy, ADMIN_ACTOR);
    assert.ok(await prisma.auditLog.findFirst({ where: { action: "run.hold.place", target: `user:${customer.user.id}`, actor: ADMIN_ACTOR } }), "the lifecycle wrote its row");
    const placedRow = (await timeline(ticket.reference)).find((entry) => entry.action === "abuse.ticket.place_hold");
    assert.equal(placedRow.meta.flagId, flag.id);
    assert.equal(placedRow.meta.scope, "customer");
    assert.match((await fresh(ticket.id)).actionTaken, /placed a hold on the customer's account\. Runs under it do not start\.$/);

    // The same hold twice adds nothing.
    assert.match((await replayForm(admin, place, { scope: "customer", reason: why, confirm: true })).location || "", /\?ok=hold-exists&step=contain#contain$/);
    assert.equal(await prisma.abuseFlag.count({ where: { ticketId: ticket.id } }), 1);

    // Another run of the customer waits. It is parked, so no other suite sweeps it out of the queue.
    const waiting = track(await createOpenRun({ status: "PENDING_VERIFICATION", customer }));
    const held = await page(path);
    const containHeld = section(held.html, "contain");
    assert.match(containHeld, /data-open-holds="1"/);
    assert.match(containHeld, new RegExp(`data-hold="${flag.id}"`));
    assert.match(text(containHeld), new RegExp(`Every run of ${escape(customer.user.email)} Reason: ${escape(why)} Placed ${STAMP} by ${escape(ADMIN_ACTOR)}\\. 1 run under it right now\\.`));
    assert.match(text(held.html), /1 open hold/, "the chip on the ticket");

    // The customer is visibly under a hold: on the customer page, in the list, on the holds page, on the overview.
    const account = await page(`/admin/customers/${customer.user.id}`);
    assert.match(account.html, /data-under-hold="account"/);
    assert.match(text(account.html), /Under hold/);
    assert.match(text(account.html), /Every run of this account is on hold/);
    assert.match(account.html, new RegExp(`data-run-held="${waiting.run.id}"`));
    assert.ok(!new RegExp(`data-run-held="${finished.run.id}"`).test(account.html), "a finished run is not on hold");
    assert.ok(account.html.includes(`/admin/abuse/${ticket.id}`), "with the way to the ticket");
    const list = await page(`/admin/customers?q=${encodeURIComponent(customer.user.email)}`);
    assert.match(list.html, new RegExp(`data-under-hold="${customer.user.id}"`));
    const holds = await page("/admin/abuse/holds");
    assert.equal(holds.status, 200);
    assert.match(holds.html, new RegExp(`data-hold="${flag.id}" data-hold-scope="customer"`));
    assert.ok(holds.html.includes(`Ticket ${ticket.reference}`));
    const overview = await page("/admin");
    assert.ok(overview.html.includes('href="/admin/abuse/holds"'), "the overview sends staff to the holds, not to the runs");
    assert.match((await page("/admin/abuse")).html, /Open holds/);

    // Reject: a reason and a tick, then the waiting run is stopped for good at $0.
    const reject = holdForm(await captureForms(admin, path), flag.id, "reject");
    assert.match((await replayForm(admin, reject, { reason: reasonFor("The owner confirmed that nobody ordered it") })).location || "", /\?error=confirm&step=contain#contain$/);
    assert.match((await replayForm(admin, reject, { reason: "no", confirm: true })).location || "", /\?error=reason&step=contain#contain$/);
    assert.equal((await prisma.abuseFlag.findUniqueOrThrow({ where: { id: flag.id } })).status, "open");
    assert.equal((await runRow(waiting.run.id)).status, "PENDING_VERIFICATION", "nothing is stopped without a reason and a tick");
    const started = Date.now();
    const rejected = await replayForm(admin, reject, { reason: reasonFor("The owner confirmed that nobody ordered it"), confirm: true });
    assert.match(rejected.location || "", /\?ok=hold-rejected&n=1&step=contain#contain$/);

    const decided = await prisma.abuseFlag.findUniqueOrThrow({ where: { id: flag.id } });
    assert.equal(decided.status, "rejected");
    assert.equal(decided.clearedBy, ADMIN_ACTOR);
    assert.ok(near(decided.clearedAt, started));
    assert.match(decided.note, /The owner confirmed that nobody ordered it/);
    const stopped = await runRow(waiting.run.id);
    assert.equal(stopped.status, "CANCELLED");
    assert.equal(stopped.chargedCents, 0);
    assert.match(stopped.stopReason, /^\[kill:waived\]/);
    assert.equal((await walletOf(customer.user.id)).heldCents, 0, "its hold on the balance is released");

    const state = await fresh(ticket.id);
    assert.ok(near(state.runStoppedAt, started), "rejecting stopped a run, so the ticket has a stop time");
    assert.match(state.actionTaken, /rejected under the hold \([^)]*disputes the test[^)]*\)\. 1 run was stopped at no charge to the customer\.$/);
    const rejectedRow = (await timeline(ticket.reference)).find((entry) => entry.action === "abuse.ticket.reject_hold");
    assert.equal(rejectedRow.actor, ADMIN_ACTOR);
    assert.deepEqual(rejectedRow.meta.runs, [waiting.run.id]);
    assert.ok(await prisma.auditLog.findFirst({ where: { action: "run.hold.reject", target: `user:${customer.user.id}`, actor: ADMIN_ACTOR } }));

    const shown = await page(rejected.location.replace(/#.*$/, ""));
    const containAfter = section(shown.html, "contain");
    assert.match(text(containAfter), /The hold is rejected\. 1 run under it was stopped at no charge to the customer\./);
    assert.match(containAfter, /data-open-holds="0"/);
    assert.match(containAfter, /data-hold-decided="rejected"/);
    const accountAfter = await page(`/admin/customers/${customer.user.id}`);
    assert.ok(!/data-under-hold=/.test(accountAfter.html), "the account is no longer under a hold");
    assert.ok(!text(accountAfter.html).includes("Under hold"));
    assert.match(text(accountAfter.html), /Rejected/, "the decided hold stays in the account's history");

    // The same decision from a stale page.
    assert.match((await replayForm(admin, reject, { reason: reasonFor("Clicked again on a stale page"), confirm: true })).location || "", /\?ok=hold-decided&step=contain#contain$/);
  });
});

test("a hold on the run of a ticket pauses it, and a stop from the abuse desk replaces the pause and ends the run for good", async () => {
  await undisturbed(async (track) => {
    const fixture = track(await createOpenRun({ status: "RUNNING", pool, ip: address(8), authorize: false }));
    const { customer, run, host } = fixture;
    const ticket = await arrangeTicket({ runId: run.id, userId: customer.user.id, target: host });
    const path = `/admin/abuse/${ticket.id}`;

    // Four requests in a row, and the checks after them: suites that claim runs empty the queue all the time.
    const first = await page(path);
    const place = pickForm(formsIn(first.html, path), (item) => item.fields.some(([name]) => name === "scope") && item.fields.some(([name]) => name === "ticketId"));
    const why = reasonFor("Paused until the owner of the target answers");
    const started = Date.now();
    const placed = await replayForm(admin, place, { scope: "run", reason: why, confirm: true });
    const paused = await runRow(run.id);
    const held = await page(path);
    const stop = pickForm(formsIn(held.html, path), "Stop this run");
    const stopped = await replayForm(admin, stop, { reason: reasonFor("The owner confirmed that nobody ordered it"), confirm: true });
    await assertUndisturbed(run.id);

    // The run was open, so it was offered as what the hold covers.
    assert.ok(place.html.includes(`This run only (${host})`));
    assert.match(placed.location || "", /\?ok=hold-placed&step=contain#contain$/);
    const flag = await prisma.abuseFlag.findFirstOrThrow({ where: { ticketId: ticket.id } });
    flagIds.push(flag.id);
    assert.equal(flag.runId, run.id);
    assert.equal(flag.userId, null);
    assert.match((await fresh(ticket.id)).actionTaken, new RegExp(`placed a hold on run ${run.id}\\. Runs under it do not start\\.\\n`));

    // The hold told the worker to pause: the run would go back in line when it has stopped.
    assert.equal(paused.status, "RUNNING");
    assert.ok(near(paused.stopRequestedAt, started));
    assert.match(paused.stopReason, /^\[hold\] /);
    const contain = section(held.html, "contain");
    assert.match(contain, /data-stop-order="hold"/);
    assert.match(text(contain), new RegExp(`A stop was ordered ${STAMP} by ${escape(ADMIN_ACTOR)}: a pause for a review\\.`));
    assert.match(
      text(contain),
      /An order from the abuse desk replaces that one and ends the run for good\. The ten minutes of the first order keep running\. No valid authorization is on file for this run right now, so the stop costs the customer nothing\./,
    );
    assert.match(text(contain), new RegExp(`Run ${run.id} \\(${escape(host)}, ${escape(customer.user.email)}\\) Reason: ${escape(why)}`), "the hold names the run it covers");

    // A pause is not the end: the stop from the desk replaced it. The clock of the first order keeps running.
    assert.match(stopped.location || "", /\?ok=stop-already-requested&charge=waived&step=contain#contain$/);
    const killed = await runRow(run.id);
    assert.equal(killed.status, "RUNNING");
    assert.match(killed.stopReason, /^\[kill:waived\] Abuse ticket /, "the pause became a stop for good, at no charge");
    assert.equal(killed.stopRequestedAt.getTime(), paused.stopRequestedAt.getTime(), "the worker gets no extra time");
    assert.equal((await fresh(ticket.id)).runStoppedAt.getTime(), paused.stopRequestedAt.getTime(), "the ticket carries the time of the first order");
    const row = (await timeline(ticket.reference)).find((entry) => entry.action === "abuse.ticket.stop_run");
    assert.deepEqual(row.meta.runs, [{ runId: run.id, result: "already-requested", charge: "waived" }]);

    const after = section((await page(stopped.location.replace(/#.*$/, ""))).html, "contain");
    assert.match(text(after), /A stop was already ordered for this run\. The first order's ten minutes keep running\. No valid authorization is on file for it, so the customer is not charged\./);
    assert.match(after, /data-stop-order="kill"/);
    assert.ok(!after.includes(">Stop this run<"), "nothing is left to order");
  });
});

test("the holds page places a hold on a host for every customer, and releasing it leaves the waiting run alone", async () => {
  await undisturbed(async (track) => {
    // A parked run: it waits, and no other suite sweeps it out of the queue.
    const waiting = track(await createOpenRun({ status: "PENDING_VERIFICATION" }));
    const { customer, run, host } = waiting;
    const forms = await captureForms(admin, "/admin/abuse/holds");
    const place = pickForm(forms, (item) => item.fields.some(([name]) => name === "scope") && !item.fields.some(([name]) => name === "ticketId"));
    const why = reasonFor("The hoster of this target asked us to wait");

    // What the hold covers must exist.
    assert.match((await replayForm(admin, place, { scope: "run", value: "no-such-run", reason: why, confirm: true })).location || "", /\/admin\/abuse\/holds\?error=hold-target$/);
    assert.match((await replayForm(admin, place, { scope: "customer", value: `nobody-${tag}@e2e.test`, reason: why, confirm: true })).location || "", /\?error=hold-target$/);
    assert.match((await replayForm(admin, place, { scope: "host", value: "localhost", reason: why, confirm: true })).location || "", /\?error=hold-target$/);
    assert.match((await replayForm(admin, place, { scope: "host", value: host, reason: why })).location || "", /\?error=confirm$/);
    assert.equal(await prisma.abuseFlag.count({ where: { host } }), 0);

    // A pasted URL with www is the same host.
    const placed = await replayForm(admin, place, { scope: "host", value: `https://WWW.${host}/login?next=1`, reason: why, confirm: true });
    assert.match(placed.location || "", /^\/admin\/abuse\/holds\?ok=hold-placed$/);
    const flag = await prisma.abuseFlag.findFirstOrThrow({ where: { host } });
    flagIds.push(flag.id);
    assert.equal(flag.status, "open");
    assert.equal(flag.runId, null);
    assert.equal(flag.userId, null);
    assert.equal(flag.ticketId, null);
    assert.equal(flag.createdBy, ADMIN_ACTOR);
    assert.ok(await prisma.auditLog.findFirst({ where: { action: "run.hold.place", target: `host:${host}`, actor: ADMIN_ACTOR } }));

    const listed = await page("/admin/abuse/holds?ok=hold-placed");
    assert.match(text(listed.html), /The hold is placed\. Runs under it do not start until it is released\./);
    assert.match(listed.html, new RegExp(`data-hold="${flag.id}" data-hold-scope="host"`));
    const item = listed.html.match(new RegExp(`<li[^>]*data-hold="${flag.id}"[\\s\\S]*?</li>`))?.[0] || "";
    assert.match(text(item), new RegExp(`Every run against ${escape(host)}, from any customer ${escape(why)} Placed ${STAMP} by ${escape(ADMIN_ACTOR)}\\.`), "what it covers, why, and who placed it");
    assert.match(text(item), /1 run under it/);

    // The customer whose run it stops is marked, without a hold on the account itself.
    const account = await page(`/admin/customers/${customer.user.id}`);
    assert.match(account.html, /data-under-hold="partly"/);
    assert.match(text(account.html), /A hold stands in front of runs of this account/);
    assert.match(account.html, new RegExp(`data-run-held="${run.id}"`));
    assert.match((await page(`/admin/customers?q=${encodeURIComponent(customer.user.email)}`)).html, new RegExp(`data-under-hold="${customer.user.id}"`));

    // Release: a reason and a tick.
    const release = holdForm(await captureForms(admin, "/admin/abuse/holds"), flag.id, "release");
    assert.match((await replayForm(admin, release, { reason: "ok", confirm: true })).location || "", /\/admin\/abuse\/holds\?error=reason$/);
    assert.match((await replayForm(admin, release, { reason: reasonFor("The hoster confirmed the test by phone") })).location || "", /\?error=confirm$/);
    const started = Date.now();
    const released = await replayForm(admin, release, { reason: reasonFor("The hoster confirmed the test by phone"), confirm: true });
    // The count is of runs that went back in line. A parked run waits for its owner, not for us.
    assert.match(released.location || "", /^\/admin\/abuse\/holds\?ok=hold-released&n=0$/);

    const decided = await prisma.abuseFlag.findUniqueOrThrow({ where: { id: flag.id } });
    assert.equal(decided.status, "released");
    assert.equal(decided.clearedBy, ADMIN_ACTOR);
    assert.ok(near(decided.clearedAt, started));
    assert.match(decided.note, /The hoster confirmed the test by phone/);
    const still = await runRow(run.id);
    assert.equal(still.status, "PENDING_VERIFICATION", "the run is not stopped by a release");
    assert.equal(still.stopRequestedAt, null);
    assert.ok(await prisma.auditLog.findFirst({ where: { action: "run.hold.release", target: `host:${host}`, actor: ADMIN_ACTOR } }));

    const after = await page(released.location);
    assert.match(text(after.html), /The hold is lifted\. No run went back in line\./);
    assert.ok(!new RegExp(`<li[^>]*data-hold="${flag.id}"`).test(after.html), "it left the open holds");
    assert.match(after.html, /data-hold-decided="released"/);
    assert.ok(!/data-under-hold=/.test((await page(`/admin/customers/${customer.user.id}`)).html));
    assert.match((await replayForm(admin, release, { reason: reasonFor("Clicked again on a stale page"), confirm: true })).location || "", /\?ok=hold-decided$/);
  });
});

test("containment is refused to everyone but staff: signed out to /login, a customer gets a 404, and nothing changes", async () => {
  await undisturbed(async (track) => {
    const fixture = track(await createOpenRun({ status: "RUNNING", pool, ip: address(7), authorize: false }));
    const { customer, run, host } = fixture;
    const ticket = await arrangeTicket({ runId: run.id, userId: customer.user.id, target: host, sourceIp: address(7) });
    const forms = await captureForms(admin, `/admin/abuse/${ticket.id}`);
    const picked = [
      ["stop this run", pickForm(forms, "Stop this run"), {}],
      ["stop every run on the address", pickForm(forms, "Each run is judged on its own record"), {}],
      ["place a hold", pickForm(forms, (item) => item.fields.some(([name]) => name === "scope")), { scope: "customer" }],
    ];
    const anonymous = new Client();
    const outsider = await customerClient();
    for (const [label, form, extra] of picked) {
      const fields = { ...extra, reason: reasonFor("Posted by somebody who is not staff"), confirm: true };
      const signedOut = await replayForm(anonymous, form, fields);
      assert.ok([303, 307].includes(signedOut.status) && /\/login/.test(signedOut.location || ""), `${label}: signed out goes to /login (got ${signedOut.status} ${signedOut.location})`);
      const asCustomer = await replayForm(outsider, form, fields);
      assert.equal(asCustomer.status, 404, `${label}: a customer gets a 404`);
      assert.ok(!`${signedOut.body}${asCustomer.body}`.includes(ticket.reference), `${label}: the refusal says nothing about the ticket`);
    }
    // What a refused post must not have done. (Another suite may have swept the run out of the
    // queue meanwhile. That leaves no stop order and no audit row, so these checks hold either way.)
    const untouched = await runRow(run.id);
    assert.equal(untouched.stopRequestedAt, null, "no stop was ordered");
    assert.equal(untouched.stopActor, null);
    assert.equal(await prisma.auditLog.count({ where: { target: `run:${run.id}`, action: { in: ["run.kill", "run.stop", "run.hold.place"] } } }), 0, "the kill switch was not touched");
    assert.equal(await prisma.auditLog.count({ where: { target: `ip:${address(7)}`, action: "run.kill" } }), 0);
    assert.equal(await prisma.abuseFlag.count({ where: { OR: [{ ticketId: ticket.id }, { userId: customer.user.id }] } }), 0, "no hold was placed");
    assert.equal((await fresh(ticket.id)).runStoppedAt, null);
    assert.equal((await timeline(ticket.reference)).length, 0, "and nothing was written on the ticket");
  });
});

test("each open hold shows how long it is open, and a hold open for more than seven days is a line of its own on the overview", async () => {
  // Two holds on hosts nobody runs against, so no run is touched: one placed eight days ago, one this morning.
  const now = Date.now();
  const old = await prisma.abuseFlag.create({
    data: { host: uniqueHost("old-hold"), reason: reasonFor("Waiting for the hoster since last week"), createdBy: ADMIN_ACTOR, createdAt: new Date(now - 8 * 24 * HOUR - 10 * MINUTE) },
  });
  const young = await prisma.abuseFlag.create({
    data: { host: uniqueHost("new-hold"), reason: reasonFor("Placed this morning"), createdBy: ADMIN_ACTOR, createdAt: new Date(now - 2 * HOUR - 10 * MINUTE) },
  });
  flagIds.push(old.id, young.id);

  const holds = await page("/admin/abuse/holds");
  assert.equal(holds.status, 200);
  const item = (id) => holds.html.match(new RegExp(`<li[^>]*data-hold="${id}"[\\s\\S]*?</li>`))?.[0] || "";
  assert.match(item(old.id), /data-hold-old="true"/);
  assert.match(text(item(old.id)), new RegExp(`Placed ${STAMP} by ${escape(ADMIN_ACTOR)}\\. Open for 8 d 0 h\\.`), "the age, next to when and by whom");
  assert.match(text(item(old.id)), /Open more than 7 days/);
  assert.match(item(young.id), /data-hold-old="false"/);
  assert.match(text(item(young.id)), /Open for 2 h 1\d min\./);
  assert.ok(!text(item(young.id)).includes("Open more than 7 days"), "a young hold is not marked");
  assert.ok(Number(holds.html.match(/data-old-holds="(\d+)"/)?.[1]) >= 1);
  assert.match(text(holds.html), /(One has|\d+ have) been open for more than 7 days\./, "the old ones are counted above the list");
  assert.match(text(holds.html), /a hold that is open for more than 7 days is listed under Needs attention on the overview\./);

  // The overview: the old hold has a line of its own, the young one waits with the others.
  const overview = await page("/admin");
  const line = overview.html.match(/<li[^>]*data-attention="old-holds"[\s\S]*?<\/li>/)?.[0] || "";
  assert.ok(line, "the overview asks for attention for the old hold");
  const counted = text(line).match(/(\d+) holds? (?:has|have) been open for more than 7 days\. The runs under (?:it|them) wait and keep their budget reserved\./);
  assert.ok(counted && Number(counted[1]) >= 1, `the line counts the old holds: ${text(line)}`);
  assert.ok(line.includes('href="/admin/abuse/holds"'), "and leads to the holds");
  assert.match(overview.html, /data-attention="holds"/, "the hold of this morning is one of the holds that wait for a decision");
});

test("the counter-notice follows the run: in progress before the hold, being paused under it", async () => {
  const draft = (html) =>
    (html.match(/data-draft="counter-notice"[\s\S]*?<textarea[^>]*>([\s\S]*?)<\/textarea>/)?.[1] || "")
      .replaceAll("&#x27;", "'")
      .replaceAll("&quot;", '"')
      .replaceAll("&amp;", "&");
  await undisturbed(async (track) => {
    // A run that is being worked on, with a complete authorization record.
    const fixture = track(await createOpenRun({ status: "RUNNING", pool, ip: address(9), authorize: true }));
    const { run } = fixture;
    const ticket = await arrangeTicket({ sourceIp: address(9), occurredAt: new Date(Date.now() - 2 * MINUTE) });
    const path = `/admin/abuse/${ticket.id}`;
    const link = pickForm(await captureForms(admin, path), (item) => item.fields.some(([name, value]) => name === "runId" && value === run.id));
    assert.match((await replayForm(admin, link)).location || "", /ok=linked&step=record#record$/);

    const before = await page(path);
    const place = pickForm(formsIn(before.html, path), (item) => item.fields.some(([name]) => name === "scope") && item.fields.some(([name]) => name === "ticketId"));
    const placed = await replayForm(admin, place, { scope: "customer", reason: reasonFor("Waiting for the owner of the target"), confirm: true });
    const held = await page(path);
    await assertUndisturbed(run.id);

    assert.match(draft(before.html), /The run is still in progress\. We can pause it at once while this is resolved: tell us if you want that\./);
    assert.match(placed.location || "", /\?ok=hold-placed&step=contain#contain$/);
    flagIds.push((await prisma.abuseFlag.findFirstOrThrow({ where: { ticketId: ticket.id } })).id);
    assert.match(draft(held.html), /The run is being paused: it stops sending traffic within ten minutes and does not start again until this is resolved\./);
    assert.ok(!draft(held.html).includes("keep the run paused"));
  });
});

// ---------------------------------------------------------------------------
// Withdraw the report of a finished run (Q&A S26, R28)
// ---------------------------------------------------------------------------

test("the report of a finished run is withdrawn from its ticket: codes, record and file go, the customer is told why, and the ticket and the log say so", async () => {
  const customer = await createCustomer({ verifiedDomain: true });
  const key = await createUserKey(customer.user.id, `fixture-pass-${tag}`);
  const code = "WDRW-C0DE-TEST";
  const sealed = await createSealedReport({ user: customer.user, domain: customer.domain, key, code, chargedCents: 3_000 });
  // Another finished run of the customer that did not end with a report, while its upload is still stored.
  const failed = await createSealedReport({ user: customer.user, domain: customer.domain, key, code: "FAIL-C0DE-TEST", chargedCents: 0 });
  await prisma.run.update({ where: { id: failed.run.id }, data: { status: "FAILED" } });
  cleanup.push(async () => {
    await prisma.auditLog.deleteMany({ where: { OR: [{ userId: customer.user.id }, { target: { in: [`run:${sealed.run.id}`, `run:${failed.run.id}`] } }] } });
    await prisma.run.deleteMany({ where: { userId: customer.user.id } });
    await prisma.ownershipProof.deleteMany({ where: { userId: customer.user.id } });
    await prisma.user.deleteMany({ where: { id: customer.user.id } });
    await fs.rm(failed.bundle.storageKey, { force: true });
  });
  const host = customer.domain.hostname;
  const ticket = await arrangeTicket({ runId: sealed.run.id, userId: customer.user.id, target: host });
  const path = `/admin/abuse/${ticket.id}`;

  // The contain step says what is kept and what can be removed, shows the report, and the way to a refund.
  const before = section((await page(path)).html, "contain");
  assert.match(text(before), /This ticket, the authorization record, the audit log and the traffic samples are always kept\./);
  assert.match(text(before), /the report of a finished run can be withdrawn below\./);
  assert.ok(!text(before).includes("Nothing is deleted"), "the old sentence is gone");
  assert.match(before, /data-report-state="stored"/);
  assert.match(text(before), new RegExp(`The sealed report of this run is stored since ${STAMP}, and the customer can open it\\.`));
  assert.match(text(before), /This run was charged €30\.00: when that was under an invalid authorization, refund it with a refund or a correction on the payments of /);
  assert.ok(before.includes(`href="/admin/payments?q=${encodeURIComponent(customer.user.email)}"`), "the refund link opens the payments of this customer");

  const form = pickForm(await captureForms(admin, path), "Withdraw the report");
  assert.ok(form.html.includes(`Withdraw the report of the run against ${host}. The customer can no longer open it, and this cannot be undone.`));
  const why = reasonFor("The owner of the site did not authorize this assessment");

  // Not without a tick or a reason, and for nobody but staff.
  assert.match((await replayForm(admin, form, { reason: why })).location || "", /\?error=confirm&step=contain#contain$/);
  assert.match((await replayForm(admin, form, { reason: "short", confirm: true })).location || "", /\?error=reason&step=contain#contain$/);
  const signedOut = await replayForm(new Client(), form, { reason: why, confirm: true });
  assert.ok([303, 307].includes(signedOut.status) && /\/login/.test(signedOut.location || ""), `signed out goes to /login (got ${signedOut.status})`);
  assert.equal((await replayForm(await customerClient(), form, { reason: why, confirm: true })).status, 404);
  assert.equal((await replayForm(await customerClient(customer.user.email), form, { reason: why, confirm: true })).status, 404, "not even the owner");
  assert.equal(await prisma.reportBundle.count({ where: { runId: sealed.run.id } }), 1, "nothing was withdrawn so far");

  const since = Date.now();
  const done = await replayForm(admin, form, { reason: why, confirm: true });
  assert.equal(done.status, 303);
  assert.match(done.location || "", /\?ok=report-withdrawn&step=contain#contain$/);

  // Everything that made up the report is gone, and the old link leads nowhere.
  assert.equal(await prisma.reportBundle.count({ where: { runId: sealed.run.id } }), 0, "the record");
  assert.equal(await prisma.deliveryCode.count({ where: { bundleId: sealed.bundle.id } }), 0, "its delivery codes");
  await assert.rejects(fs.stat(sealed.bundle.storageKey), /ENOENT/, "the stored file");
  assert.equal((await new Client().postJson(`/api/delivery/${sealed.token}`, { code })).status, 404, "the old link and code open nothing");

  // On record: the removal itself, with the ticket and the reason, and the step on the ticket.
  const removal = await prisma.auditLog.findMany({ where: { action: "report.withdraw", target: `run:${sealed.run.id}` } });
  assert.equal(removal.length, 1);
  assert.equal(removal[0].actor, ADMIN_ACTOR);
  assert.equal(removal[0].userId, customer.user.id);
  assert.ok(removal[0].meta.reason.includes(ticket.reference) && removal[0].meta.reason.includes(why));
  const steps = (await timeline(ticket.reference)).filter((entry) => entry.action === "abuse.ticket.withdraw_report");
  assert.equal(steps.length, 1);
  assert.equal(steps[0].actor, ADMIN_ACTOR);
  assert.deepEqual([steps[0].meta.runId, steps[0].meta.reason, steps[0].meta.customerTold], [sealed.run.id, why, true]);
  assert.match(
    (await fresh(ticket.id)).actionTaken,
    new RegExp(`withdrew the report of run ${sealed.run.id} \\(${escape(host)}\\)\\. Its delivery codes and the sealed file are deleted\\. The customer was told why by notice and mail\\.$`),
  );

  // The customer hears it once, in the portal and by mail, with the reason and nothing secret.
  const notices = await prisma.notification.findMany({ where: { userId: customer.user.id, kind: "report_withdrawn" } });
  assert.equal(notices.length, 1);
  assert.equal(notices[0].title, `Report withdrawn for ${host}`);
  assert.equal(notices[0].href, `/assessments/${sealed.run.id}`);
  assert.match(notices[0].body, new RegExp(`^Our abuse desk withdrew the sealed report of your assessment of ${escape(host)}, finished on `));
  assert.match(notices[0].body, /The sealed file and its delivery codes are deleted, so the report can no longer be opened\./);
  assert.ok(notices[0].body.includes(`The reason: ${why}.`));
  const mail = await waitForMail({ to: customer.user.email, subject: `Report withdrawn for ${host}`, since });
  assert.ok(mail.text.includes(why), "the mail says why");
  assert.ok(!mail.text.includes(code) && !mail.text.includes(sealed.token), "and carries no code and no link");
  const owner = await customerClient(customer.user.email);
  const runPage = (await (await owner.get(`/assessments/${sealed.run.id}`)).text()).replaceAll("<!-- -->", "");
  assert.match(runPage, /data-final-report-card="withdrawn"/, "the run page says that the report was withdrawn");

  // The ticket: the report is gone, who withdrew it and when, and no button.
  const after = await page(done.location.replace(/#.*$/, ""));
  const contain = section(after.html, "contain");
  assert.match(text(contain), /The report is withdrawn: its delivery codes, the sealed file and its record are deleted, and the customer was told why by notice and mail\./);
  assert.match(contain, /data-report-state="withdrawn"/);
  assert.match(text(contain), new RegExp(`The report of this run was withdrawn ${STAMP} by ${escape(ADMIN_ACTOR)}\\.`));
  assert.ok(!contain.includes(">Withdraw the report<"), "nothing is left to withdraw");
  assert.match(after.html, /data-timeline="abuse\.ticket\.withdraw_report"/);

  // The same click from a stale page changes nothing.
  assert.match((await replayForm(admin, form, { reason: why, confirm: true })).location || "", /\?ok=withdraw-none&step=contain#contain$/);
  assert.equal(await prisma.auditLog.count({ where: { action: "report.withdraw", target: `run:${sealed.run.id}` } }), 1);
  assert.equal(await prisma.notification.count({ where: { userId: customer.user.id, kind: "report_withdrawn" } }), 1);

  // A run that did not end with a report offers nothing to withdraw, and nothing to refund. (The runs job of
  // another suite may remove its leftover upload at any moment: then there is nothing stored at all.)
  const other = await arrangeTicket({ runId: failed.run.id, userId: customer.user.id, target: host });
  const otherContain = section((await page(`/admin/abuse/${other.id}`)).html, "contain");
  const otherState = otherContain.match(/data-report-state="([a-z-]+)"/)?.[1];
  assert.ok(["held-back", "withdrawn"].includes(otherState), `no report is offered for a failed run (state ${otherState})`);
  if (otherState === "held-back") assert.match(text(otherContain), /This run did not end with a report, so the customer cannot open what the scanner uploaded for it\./);
  assert.ok(!otherContain.includes(">Withdraw the report<"));
  assert.ok(!otherContain.includes("data-refund-hint"));
});

// ---------------------------------------------------------------------------
// Support: a new delivery code for the owner
// ---------------------------------------------------------------------------

test("staff can have a new delivery code mailed to the owner of a sealed report, and never see the code or the link", async () => {
  const customer = await createCustomer({ verifiedDomain: true });
  const key = await createUserKey(customer.user.id, `fixture-pass-${tag}`);
  const oldCode = "0LDC-0DE0-TEST";
  const sealed = await createSealedReport({ user: customer.user, domain: customer.domain, key, code: oldCode });
  cleanup.push(async () => {
    await prisma.auditLog.deleteMany({ where: { OR: [{ userId: customer.user.id }, { target: `run:${sealed.run.id}` }] } });
    await prisma.run.deleteMany({ where: { userId: customer.user.id } });
    await prisma.ownershipProof.deleteMany({ where: { userId: customer.user.id } });
    await prisma.user.deleteMany({ where: { id: customer.user.id } });
  });
  const path = `/admin/customers/${customer.user.id}`;
  const host = customer.domain.hostname;

  const before = await page(path);
  assert.equal(before.status, 200);
  assert.match(before.html, new RegExp(`data-reissue="${sealed.run.id}"`));
  assert.match(text(before.html), /Send a new code/);
  assert.match(text(before.html), /It goes to the account address only\. You never see the code or the link\./, "said next to the button");

  const form = pickForm(await captureForms(admin, path), (item) => item.fields.some(([name, value]) => name === "runId" && value === sealed.run.id));
  const codes = () => prisma.deliveryCode.findMany({ where: { bundleId: sealed.bundle.id }, orderBy: { createdAt: "asc" } });

  // Not without the tick, not for anybody but staff.
  const noTick = await replayForm(admin, form);
  assert.match(noTick.location || "", new RegExp(`^/admin/customers/${customer.user.id}\\?error=confirm&run=${sealed.run.id}#runs$`));
  const signedOut = await replayForm(new Client(), form, { confirm: true });
  assert.ok([303, 307].includes(signedOut.status) && /\/login/.test(signedOut.location || ""), `signed out goes to /login (got ${signedOut.status})`);
  assert.equal((await replayForm(await customerClient(), form, { confirm: true })).status, 404);
  assert.equal((await replayForm(await customerClient(customer.user.email), form, { confirm: true })).status, 404, "not even the owner can use the staff path");
  assert.equal((await codes()).length, 1, "no new code so far");
  assert.equal((await codes())[0].lockedAt, null, "and the old one still works");

  const since = Date.now();
  const sent = await replayForm(admin, form, { confirm: true });
  assert.equal(sent.status, 303);
  assert.match(sent.location || "", new RegExp(`^/admin/customers/${customer.user.id}\\?ok=reissue-(sent|pending)&run=${sealed.run.id}#runs$`));

  const issued = await codes();
  assert.equal(issued.length, 2);
  assert.ok(issued[0].lockedAt, "the old code stops working");
  assert.equal(issued[1].lockedAt, null);
  assert.ok(issued[1].expiresAt.getTime() > Date.now() + 47 * HOUR, "the new one is good for 48 hours");

  // The code and the link go to the owner by mail, and nowhere else.
  const mail = await waitForMail({ to: customer.user.email, subject: "New delivery code", since });
  const code = matchFrom(mail, /[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}/)?.[0];
  const token = matchFrom(mail, /\/delivery\/([A-Za-z0-9_-]{16,})/)?.[1];
  assert.ok(code && code !== oldCode, "the mail carries the new code");
  assert.ok(token, "and the link to the delivery page");

  const row = await prisma.auditLog.findFirst({ where: { action: "delivery.reissue.staff", target: `run:${sealed.run.id}` } });
  assert.ok(row, "the reissue is in the audit log");
  assert.equal(row.actor, ADMIN_ACTOR);
  assert.equal(row.userId, customer.user.id);
  assert.ok(!JSON.stringify(row.meta).includes(code) && !JSON.stringify(row.meta).includes(token), "the audit row holds neither");

  const shown = await page(sent.location.replace(/#.*$/, ""));
  const runs = section(shown.html, "runs");
  assert.match(runs, /data-notice="ok"/);
  assert.match(
    text(runs),
    new RegExp(`A new code for the report of ${escape(host)} (was mailed to the account address|is issued and its mail is waiting to go out)\\. The old code no longer works\\.`),
  );
  assert.ok(shown.html.includes("delivery.reissue.staff"), "the account's recent activity shows it");
  for (const [name, secret] of Object.entries({ code, token, oldCode, oldToken: sealed.token, codeHmac: issued[1].codeHmac, tokenHash: issued[1].tokenHash })) {
    assert.ok(!shown.html.includes(secret), `the customer page does not show the ${name}`);
    assert.ok(!`${sent.body}${sent.location}`.includes(secret), `the answer to the click does not carry the ${name}`);
  }

  // A run without a sealed report, and a run that does not exist.
  const bare = await prisma.run.create({
    data: { userId: customer.user.id, domainId: customer.domain.id, url: `https://${host}/`, host, status: "FAILED", customerBudgetCents: 5_000, internalCapCents: 400, finishedAt: new Date() },
  });
  assert.match((await replayForm(admin, form, { runId: bare.id, confirm: true })).location || "", new RegExp(`\\?error=reissue-missing&run=${bare.id}#runs$`));
  const unknown = await replayForm(admin, form, { runId: "no-such-run", confirm: true });
  assert.match(unknown.location || "", /^\/admin\/customers\?error=run$/);
  assert.match(text((await page(unknown.location)).html), /That run does not exist\./);
  assert.equal((await codes()).length, 2);
});

// ---------------------------------------------------------------------------
// Signal: our mail reported as spam
// ---------------------------------------------------------------------------

test("a spam complaint about our mail shows on the abuse desk as a signal, and holds nothing", async () => {
  const customer = await createCustomer({ verifiedDomain: true });
  cleanup.push(async () => {
    await prisma.auditLog.deleteMany({ where: { action: "email.complaint", userId: customer.user.id } });
    await prisma.ownershipProof.deleteMany({ where: { userId: customer.user.id } });
    await prisma.user.deleteMany({ where: { id: customer.user.id } });
  });
  const masked = `s***-${tag}@victim.e2e.test`;
  const holdsBefore = await prisma.abuseFlag.count({ where: { userId: customer.user.id } });
  // What the mail provider's webhook writes when a recipient marks our mail as spam.
  await prisma.auditLog.create({
    data: {
      actor: "system",
      action: "email.complaint",
      target: `user:${customer.user.id}`,
      userId: customer.user.id,
      meta: { outboxId: `fixture-${tag}`, kind: "domain_verification", address: masked, suppressed: true },
    },
  });

  const desk = await page("/admin/abuse");
  assert.equal(desk.status, 200);
  const signal = desk.html.match(/<section[^>]*data-complaints="\d+"[\s\S]*?<\/section>/)?.[0] || "";
  assert.ok(signal, "the desk has a section for it");
  assert.match(text(signal), /Mail reported as spam/);
  assert.match(text(signal), /This is a signal, not an abuse notice: nothing is held or stopped because of it\./);
  const entry = signal.match(new RegExp(`<li[^>]*data-complaint[^>]*>(?:(?!</li>)[\\s\\S])*${escape(masked)}[\\s\\S]*?</li>`))?.[0] || "";
  assert.ok(entry, "the complaint is listed with its masked address");
  assert.match(text(entry), /domain verification mail/);
  assert.match(text(entry), /We no longer mail this address\./);
  assert.ok(entry.includes(`/admin/customers/${customer.user.id}`), "with the way to the account that caused the mail");
  assert.ok(entry.includes(customer.user.email));

  assert.equal(await prisma.abuseFlag.count({ where: { userId: customer.user.id } }), holdsBefore, "no hold is placed by a complaint");
  assert.ok(!/data-under-hold=/.test((await page(`/admin/customers/${customer.user.id}`)).html));
});
