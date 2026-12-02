// Credit expiry through the running app: the `credits` job the way a cron calls it,
// and the wallet page, which settles what is due before it shows any number.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { createCustomer, uniqueEmail } from "../support/factories.mjs";
import { Client, waitForApp } from "../support/http.mjs";
import { runJob } from "../support/jobs.mjs";
import {
  SKIP_NO_CHECKOUT,
  addLot,
  assertBooks,
  fakeSessionFor,
  fakeStripe,
  heldRun,
  pendingStripePayment,
  postForm,
  readPage,
} from "../support/money.mjs";

const DAY = 24 * 60 * 60 * 1000;

before(async () => {
  await waitForApp();
});

after(async () => {
  await disconnect();
});

const customer = (options = {}) => createCustomer({ email: uniqueEmail("money-job"), ...options });

/** The job is global and refuses to run twice at once inside one app process: wait for our turn. */
async function runCredits() {
  for (let attempt = 0; attempt < 20; attempt++) {
    const answer = await runJob("credits");
    if (answer.status !== 409) return answer;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("the credits job stayed busy");
}

test("the job endpoint needs the cron secret", async () => {
  const missing = await fetch(`${TEST.appUrl}/api/internal/jobs/credits`, { method: "POST" });
  assert.equal(missing.status, 401);
  const wrong = await fetch(`${TEST.appUrl}/api/internal/jobs/credits`, { method: "POST", headers: { "x-cron-secret": "not-the-secret-at-all" } });
  assert.equal(wrong.status, 401);
});

test("the credits job removes credit that passed its 42 days and leaves valid credit alone", async () => {
  const { user } = await customer();
  await addLot(user.id, 5000, { expiresInDays: -1 });
  await addLot(user.id, 7000, { expiresInDays: 20 });

  const answer = await runCredits();
  assert.equal(answer.status, 200);
  assert.equal(answer.body.ran, true);
  assert.ok(answer.body.result.expiredCents >= 5000, JSON.stringify(answer.body.result));
  assert.equal(answer.body.result.errors, 0);

  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 7000);
  assert.deepEqual(state.ledger.map((row) => [row.kind, row.amountCents]), [
    ["TOPUP", 5000],
    ["TOPUP", 7000],
    ["EXPIRY", -5000],
  ]);
  const notice = await prisma.notification.findFirst({ where: { userId: user.id, kind: "credit_expired" } });
  assert.equal(notice?.body, "$50.00 of unused credit passed its 42 days and was removed from your balance.");

  await runCredits();
  assert.equal((await assertBooks(user.id)).kinds.filter((kind) => kind === "EXPIRY").length, 1, "a second run expires nothing more");

  const owner = new Client();
  await owner.loginAs(user.email);
  const page = await readPage(owner, "/wallet");
  assert.match(page.text, /Available now \$70\.00/);
  assert.match(page.text, /EXPIRY Unused credit expired after 42 days/);
  assert.match(page.text, /-\$50\.00/);
  assert.doesNotMatch(page.text, /\$50\.00 left/, "the expired lot is no longer offered as credit");
});

test("the job does not expire credit that is held for a run", async () => {
  const { user, domain } = await customer({ verifiedDomain: true });
  const { lot } = await addLot(user.id, 5000, { expiresInDays: 2 });
  await heldRun({ userId: user.id, domain, budgetCents: 5000 });
  await prisma.creditLot.update({ where: { id: lot.id }, data: { expiresAt: new Date(Date.now() - DAY) } });

  const answer = await runCredits();
  assert.equal(answer.status, 200);
  const state = await assertBooks(user.id);
  assert.deepEqual([state.balanceCents, state.heldCents], [5000, 5000]);
  assert.equal(state.kinds.includes("EXPIRY"), false);

  const owner = new Client();
  await owner.loginAs(user.email);
  const page = await readPage(owner, "/wallet");
  assert.match(page.text, /\$50\.00 left from \$50\.00 · test past its date since \d{2}\/\d{2}\/\d{4} kept for your active run/);
});

test("the job reminds once at 12 days and once at 4 days before credit expires", async () => {
  const { user } = await customer();
  const { lot } = await addLot(user.id, 5000, { expiresInDays: 11.5 });
  const reminders = () => prisma.notification.findMany({ where: { userId: user.id, kind: "credit_expiring" }, orderBy: { createdAt: "asc" } });

  const first = await runCredits();
  assert.ok(first.body.result.reminders >= 1);
  await runCredits();
  assert.deepEqual((await reminders()).map((notice) => notice.title), ["Credit expires in 12 days"]);

  await prisma.creditLot.update({ where: { id: lot.id }, data: { expiresAt: new Date(Date.now() + 3.5 * DAY) } });
  await runCredits();
  await runCredits();
  const sent = await reminders();
  assert.deepEqual(sent.map((notice) => notice.title), ["Credit expires in 12 days", "Credit expires in 4 days"]);
  assert.match(sent[1].body, /^\$50\.00 of your prepaid credit expires on \d{2}\/\d{2}\/\d{4}\. Queue an assessment before then to use it\.$/);
  assert.equal(sent[1].href, "/wallet");

  const owner = new Client();
  await owner.loginAs(user.email);
  const page = await readPage(owner, "/wallet");
  assert.match(page.text, /expires \d{2}\/\d{2}\/\d{4} 4 days left/);
});

test("credit that came back from a hold with a new date gets no reminder from the job, and expires like any other credit once that date has passed", async () => {
  // The state settleRun() leaves behind (tests/unit/money-wallet-db.test.mjs proves that part): a lot whose
  // date a release set, marked credit.kept, next to ordinary credit with the same days left.
  const { user } = await customer();
  const kept = await addLot(user.id, 2000, { expiresInDays: 3.5 });
  await prisma.auditLog.create({
    data: { actor: "system", action: "credit.kept", target: `lot:${kept.lot.id}`, userId: user.id, meta: { cents: 2000, until: kept.lot.expiresAt.toISOString() } },
  });
  const ordinary = await addLot(user.id, 5000, { expiresInDays: 3.5 });

  await runCredits();
  await runCredits();
  const reminders = await prisma.notification.findMany({ where: { userId: user.id, kind: "credit_expiring" } });
  assert.deepEqual(reminders.map((notice) => notice.title), ["Credit expires in 4 days"], "one reminder, for the ordinary credit");
  assert.match(reminders[0].body, /^\$50\.00 of your prepaid credit expires on /);
  const marks = await prisma.auditLog.findMany({ where: { action: { startsWith: "credit.reminder." }, target: { in: [`lot:${kept.lot.id}`, `lot:${ordinary.lot.id}`] } } });
  assert.deepEqual(marks.map((mark) => mark.target), [`lot:${ordinary.lot.id}`]);

  const owner = new Client();
  await owner.loginAs(user.email);
  const page = await readPage(owner, "/wallet");
  assert.match(page.text, /\$20\.00 left came back from a run, valid 7 days from then · test expires \d{2}\/\d{2}\/\d{4} 4 days left/);
  assert.match(page.text, /\$50\.00 left from \$50\.00 · test expires \d{2}\/\d{2}\/\d{4} 4 days left/);

  // Past its date it goes, like any other credit that is not held for a run.
  await prisma.creditLot.update({ where: { id: kept.lot.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
  await runCredits();
  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 5000);
  assert.deepEqual(state.ledger.filter((row) => row.kind === "EXPIRY").map((row) => row.amountCents), [-2000]);
  const expired = await prisma.notification.findMany({ where: { userId: user.id, kind: "credit_expired" } });
  assert.deepEqual(expired.map((notice) => notice.body), ["$20.00 of unused credit passed its 42 days and was removed from your balance."]);
});

test("the wallet page takes expired credit off before it shows the balance, without waiting for the job", async () => {
  const { user } = await customer();
  await addLot(user.id, 5000, { expiresInDays: -3 });
  await addLot(user.id, 6000, { expiresInDays: 30 });
  const owner = new Client();
  await owner.loginAs(user.email);

  const page = await readPage(owner, "/wallet");
  assert.match(page.text, /Available now \$60\.00/);
  assert.match(page.text, /Balance \$60\.00/);
  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 6000);
  assert.deepEqual(state.kinds, ["TOPUP", "TOPUP", "EXPIRY"]);

  await readPage(owner, "/wallet");
  assert.equal((await assertBooks(user.id)).kinds.filter((kind) => kind === "EXPIRY").length, 1, "looking again expires nothing more");
});

test("a card payment that is still pending a day after checkout is closed or credited by the job", { skip: SKIP_NO_CHECKOUT }, async () => {
  const checkout = async () => {
    const email = uniqueEmail("money-stale");
    const client = new Client();
    await client.loginAs(email);
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    await postForm(client, "/wallet", 'name="amountCents"', { amountCents: 5000 });
    const payment = await prisma.payment.findFirstOrThrow({ where: { userId: user.id } });
    return { user, payment, session: await fakeSessionFor(payment.id) };
  };
  const expired = await checkout();
  const paidLate = await checkout();
  const fresh = await checkout();
  const stranger = await customer();
  const unknown = await pendingStripePayment(stranger.user.id, 5000);

  // The webhooks for these never reached us.
  await fakeStripe(`/__sessions/${expired.session.id}/expire`, { method: "POST", body: { deliver: false } });
  await fakeStripe(`/__sessions/${paidLate.session.id}/complete`, { method: "POST", body: { deliver: false } });
  await prisma.payment.updateMany({
    where: { id: { in: [expired.payment.id, paidLate.payment.id, unknown.id] } },
    data: { createdAt: new Date(Date.now() - 26 * 60 * 60 * 1000) },
  });

  const answer = await runCredits();
  assert.equal(answer.status, 200);
  const stale = answer.body.result.stalePayments;
  assert.ok(stale.checked >= 3 && stale.credited >= 1 && stale.closed >= 2, JSON.stringify(stale));
  assert.equal(stale.errors, 0);

  const row = (id) => prisma.payment.findUnique({ where: { id } });
  assert.deepEqual([(await row(expired.payment.id)).status, (await row(expired.payment.id)).raw.reason], ["FAILED", "checkout_expired"]);
  assert.equal((await row(paidLate.payment.id)).status, "PAID");
  assert.deepEqual([(await row(unknown.id)).status, (await row(unknown.id)).raw.reason], ["FAILED", "checkout_unknown_at_provider"]);
  assert.equal((await row(fresh.payment.id)).status, "PENDING", "a checkout from a minute ago is left alone");

  assert.equal((await assertBooks(paidLate.user.id)).balanceCents, 5000, "the paid one was credited");
  assert.equal((await assertBooks(expired.user.id)).balanceCents, 0);
  assert.equal((await assertBooks(stranger.user.id)).balanceCents, 0);
  assert.equal(await prisma.notification.count({ where: { userId: paidLate.user.id, kind: "topup" } }), 1);
});
