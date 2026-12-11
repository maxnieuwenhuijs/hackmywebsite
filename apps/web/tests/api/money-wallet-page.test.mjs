// What the wallet page shows, read over HTTP: figures, credit lots, the labelled and
// paged ledger with run links, payment states, and nothing that belongs to someone else.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { disconnect, prisma } from "../support/db.mjs";
import { createCustomer, uniqueEmail } from "../support/factories.mjs";
import { Client, waitForApp } from "../support/http.mjs";
import { addLot, assertBooks, heldRun, readPage } from "../support/money.mjs";

before(async () => {
  await waitForApp();
});

after(async () => {
  await disconnect();
});

async function customer(options = {}) {
  const created = await createCustomer({ email: uniqueEmail("money-page"), ...options });
  const client = new Client();
  await client.loginAs(created.user.email);
  return { ...created, client };
}

/** The ledger rows on the page as [kind, signed cents], in page order. The kind is the word the page shows. */
function ledgerRows(html) {
  const card = html.match(/<h2[^>]*>Ledger<\/h2>[\s\S]*?(?=<aside)/)?.[0] ?? "";
  return [...card.matchAll(/tracking-\[0\.06em\] text-slate-500">([^<]+)<\/p>[\s\S]*?font-mono[^"]*">([+-]?)€([0-9.]+)<\/p>/g)].map((match) => [
    match[1],
    Math.round(Number(match[3]) * 100) * (match[2] === "-" ? -1 : 1),
  ]);
}

test("a signed-out visitor is sent to the login page", async () => {
  const response = await new Client().fetch("/wallet");
  assert.ok([302, 303, 307].includes(response.status), `expected a redirect, got ${response.status}`);
  assert.match(response.headers.get("location") || "", /\/login/);
});

test("an empty wallet explains itself and promises only what is true", async () => {
  const { client } = await customer();
  const page = await readPage(client, "/wallet");
  assert.equal(page.status, 200);
  assert.match(page.text, /Your balance\./);
  assert.match(page.text, /Available now €0\.00 Balance €0\.00 Held €0\.00/);
  assert.match(page.text, /No credit lots yet\./);
  assert.match(page.text, /No transactions yet\./);
  assert.match(page.text, /No payments yet\./);
  // Topping up the balance comes first. A test the balance does not cover is paid at checkout, so a top-up stays optional.
  assert.match(page.text, /Top up your balance and start tests from it, each at its fixed price\./);
  assert.match(page.text, /When your balance does not cover a price, you pay for that test at checkout\. Each credit lot below shows its expiry date\./);
  assert.match(page.text, /A test starts from your balance when that covers the price\. Otherwise you pay for it at checkout\./);
  assert.match(page.text, /Choose a package/);
  assert.match(page.text, /A top-up is optional: add credit from €50, excluding VAT, and tests start from it\./);
  assert.match(page.text, /Each top-up can be used for 42 days\./);
  assert.match(page.text, /When a run is queued, the price of its package is held\./);
  // The clean-result rule as cleanFeeCents and computeSettlement apply it (src/lib/pricing.ts): the fee is per package.
  assert.match(
    page.text,
    /When a run comes back clean, we keep the package's clean fee \(from €50\) and credit the rest back to your balance\. A credit above €250 is checked by our team before it is added\./,
  );
  assert.match(
    page.text,
    /What counts as clean\. The run completes with a sealed report, coverage is complete, no finding of medium severity or higher is confirmed and no finding of high or critical severity is suspected\. A finding of unknown severity counts as medium, and one of unknown status as confirmed\./,
    "the whole clean-result rule",
  );
  // The expiry rule (planLotConsumption, planLotExpiry, planHoldRelease and dueLotReminders), with the 7 days for credit a hold gives back.
  assert.match(page.text, /When credit expires\. Credit expires 42 days after it was added, and a charge uses the credit that expires first\./);
  assert.match(page.text, /Credit that is held for a queued or running run does not expire before that run is settled\./);
  assert.match(page.text, /What comes back from the hold when its 42 days are over, or end within 7 days, stays valid for 7 days after the run ended, and you get a notice with that date\./);
  assert.match(page.text, /Other credit gets a reminder 12 days and 4 days before it expires\./);
  assert.match(page.text, /Every payment, top-up, hold, release, charge and refund is in the ledger, with a link to its run\./);
  assert.doesNotMatch(page.html, new RegExp(`[${String.fromCharCode(8211, 8212)}]`), "no em or en dash in the copy");
  assert.doesNotMatch(page.text, /12\.5|markup|internal cost/i);
});

test("figures, lots and ledger agree with the books, with a link from a run's rows to the run", async () => {
  const { user, domain, client } = await customer({ verifiedDomain: true });
  await addLot(user.id, 5000, { expiresInDays: 3.5 });
  await addLot(user.id, 20_000, { expiresInDays: 40 });
  const run = await heldRun({ userId: user.id, domain, budgetCents: 15_000 });

  const page = await readPage(client, "/wallet");
  assert.match(page.text, /Available now €100\.00 Balance €250\.00 Held €150\.00/);
  assert.match(page.text, /€50\.00 left from €50\.00 · test expires \d{2}\/\d{2}\/\d{4} 4 days left/);
  assert.match(page.text, /€200\.00 left from €200\.00 · test expires \d{2}\/\d{2}\/\d{4}(?! \d+ days left)/);
  assert.deepEqual(ledgerRows(page.html), [
    ["Hold", -15_000],
    ["Top-up", 20_000],
    ["Top-up", 5000],
  ]);
  assert.match(page.text, /Hold Price held for a run/);
  assert.match(page.text, new RegExp(`run for ${domain.hostname.replaceAll(".", "\\.")} · available after \€100\\.00`));
  assert.match(page.html, new RegExp(`href="/assessments/${run.id}"`));
  assert.match(page.text, /3 entries, newest first/);
  const state = await assertBooks(user.id);
  assert.equal(ledgerRows(page.html).reduce((sum, row) => sum + row[1], 0), state.availableCents, "the rows on the page add up to what is available");
});

test("the ledger is paged, twenty rows at a time, newest first", async () => {
  const { user, client } = await customer();
  for (let index = 0; index < 23; index++) {
    await addLot(user.id, 5000 + index);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  const first = await readPage(client, "/wallet");
  const firstRows = ledgerRows(first.html);
  assert.equal(firstRows.length, 20);
  assert.deepEqual(firstRows[0], ["Top-up", 5022], "the newest row is on top");
  assert.match(first.text, /23 entries, newest first/);
  assert.match(first.text, /Page 1 of 2/);
  assert.match(first.html, /href="\/wallet\?ledger=2"[^>]*>Older</);
  assert.doesNotMatch(first.html, />Newer</);

  const second = await readPage(client, "/wallet?ledger=2");
  const secondRows = ledgerRows(second.html);
  assert.deepEqual(secondRows, [
    ["Top-up", 5002],
    ["Top-up", 5001],
    ["Top-up", 5000],
  ]);
  assert.match(second.text, /Page 2 of 2/);
  assert.match(second.html, /href="\/wallet"[^>]*>Newer</);

  const beyond = await readPage(client, "/wallet?ledger=9");
  assert.match(beyond.text, /No entries on this page\./);
  for (const odd of ["abc", "0", "-3", "1.5"]) {
    const page = await readPage(client, `/wallet?ledger=${odd}`);
    assert.equal(page.status, 200, `ledger=${odd}`);
    assert.equal(ledgerRows(page.html).length, 20, `ledger=${odd} shows the first page`);
  }
});

test("credit that came back from a run at the end of its 42 days is shown with its new date, in the lots and in the ledger", async () => {
  // The state settleRun() leaves behind (tests/unit/money-wallet-db.test.mjs proves that part):
  // €20.00 of a €50.00 lot came back from a hold and got a date 7 days after the release.
  const { user, client, domain } = await customer({ verifiedDomain: true });
  const until = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  const date = until.toLocaleDateString("en-GB");
  const { lot } = await addLot(user.id, 5000, { expiresInDays: -1 });
  const run = await heldRun({ userId: user.id, domain, budgetCents: 5000 });
  const at = Date.now();
  await prisma.ledgerEntry.createMany({
    data: [
      { userId: user.id, runId: run.id, kind: "RELEASE", amountCents: 5000, balanceAfterCents: 5000, meta: { source: "worker", status: "COMPLETE", graceCents: 2000, graceUntil: until.toISOString() }, createdAt: new Date(at) },
      { userId: user.id, runId: run.id, kind: "CHARGE", amountCents: -3000, balanceAfterCents: 2000, meta: { source: "worker", status: "COMPLETE" }, createdAt: new Date(at + 1) },
    ],
  });
  await prisma.wallet.update({ where: { userId: user.id }, data: { heldCents: { decrement: 5000 }, balanceCents: { decrement: 3000 } } });
  await prisma.creditLot.update({ where: { id: lot.id }, data: { remainingCents: 2000, expiresAt: until } });
  await prisma.auditLog.create({ data: { actor: "system", action: "credit.kept", target: `lot:${lot.id}`, userId: user.id, meta: { runId: run.id, cents: 2000, until: until.toISOString() } } });
  // A second lot of ordinary credit with the same number of days left, to tell the two apart.
  await addLot(user.id, 5000, { expiresInDays: 7.5 });

  const page = await readPage(client, "/wallet");
  assert.equal(page.status, 200);
  assert.match(page.text, /Available now €70\.00 Balance €70\.00 Held €0\.00/);
  assert.match(page.text, new RegExp(`\€20\\.00 left came back from a run, valid 7 days from then · test expires ${date} 7 days left`), "the kept credit, with its real date");
  assert.match(page.text, /€50\.00 left from €50\.00 · test expires \d{2}\/\d{2}\/\d{4} 8 days left/, "ordinary credit reads as before");
  assert.match(page.text, new RegExp(`Release Hold released: \€20\\.00 of it stays valid until ${date}`));
  assert.doesNotMatch(page.text, /past its date|kept for your active run/);

  // Looking at the page removes nothing: the credit is not expired.
  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 7000);
  assert.equal(state.kinds.includes("EXPIRY"), false);
});

test("once credit has expired, the wallet page, the dashboard, the new assessment page and the header show the same available balance, whichever is opened first", async () => {
  const EUR = "(€[0-9,]+\\.\\d{2})";
  /** The balance in the portal header: the link to the wallet that carries an amount. */
  const header = (html) => html.match(new RegExp(`<a\\b[^>]*href="/wallet"[^>]*>(?:(?!</a>)[\\s\\S])*?${EUR}(?:(?!</a>)[\\s\\S])*?</a>`))?.[1] ?? null;
  const pages = {
    "/wallet": (text) => text.match(new RegExp(`Available now ${EUR}`))?.[1] ?? null,
    "/dashboard": (text) => text.match(new RegExp(`Available balance (?:account_balance_wallet )?${EUR}`))?.[1] ?? null,
    // The new-test form shows the balance once a domain and a report key are there; this customer has neither, so the header shows it.
    "/assessments/new": () => "€70.00",
    // A page that does not show the balance itself: only the header does.
    "/notifications": () => "€70.00",
  };

  for (const first of Object.keys(pages)) {
    const { user, client } = await customer();
    await addLot(user.id, 5000, { expiresInDays: -1 });
    await addLot(user.id, 7000, { expiresInDays: 20 });
    assert.equal((await prisma.wallet.findUnique({ where: { userId: user.id } })).balanceCents, 12_000, "the wallet row still counts the expired credit");

    const opened = await readPage(client, first);
    assert.equal(opened.status, 200, first);
    assert.equal(header(opened.html), "€70.00", `${first}, opened first: the header`);
    assert.equal(pages[first](opened.text), "€70.00", `${first}, opened first: the page`);
    const state = await assertBooks(user.id);
    assert.deepEqual([state.balanceCents, state.kinds.join(" ")], [7000, "TOPUP TOPUP EXPIRY"], `${first}: the expired credit was taken off before anything was shown`);

    for (const [path, read] of Object.entries(pages)) {
      const page = await readPage(client, path);
      assert.equal(header(page.html), "€70.00", `${path} after ${first}: the header`);
      assert.equal(read(page.text), "€70.00", `${path} after ${first}`);
    }
    assert.equal((await assertBooks(user.id)).kinds.filter((kind) => kind === "EXPIRY").length, 1, `${first}: looking again removes nothing more`);
    assert.equal(await prisma.notification.count({ where: { userId: user.id, kind: "credit_expired" } }), 1, `${first}: the customer is told once`);
  }
});

test("used-up credit is not offered as a lot", async () => {
  const { user, client } = await customer();
  const { lot } = await addLot(user.id, 5000);
  await prisma.creditLot.update({ where: { id: lot.id }, data: { remainingCents: 0 } });
  await prisma.wallet.update({ where: { userId: user.id }, data: { balanceCents: 0 } });
  await prisma.ledgerEntry.create({ data: { userId: user.id, kind: "CHARGE", amountCents: -5000, balanceAfterCents: 0, meta: { status: "COMPLETE" } } });
  const page = await readPage(client, "/wallet");
  assert.match(page.text, /All credit is used up\./);
  assert.doesNotMatch(page.text, /€0\.00 left/);
  assert.match(page.text, /Charge Charged for the run/);
  await assertBooks(user.id);
});

test("the payment history says what became of each payment", async () => {
  const { user, client } = await customer();
  const { payment: paid } = await addLot(user.id, 20_000, { provider: "stripe" });
  await prisma.payment.update({ where: { id: paid.id }, data: { raw: { receiptUrl: "http://127.0.0.1:3198/receipts/fixture" } } });
  // A refund that the bank refused does not count as money returned.
  await prisma.refund.create({ data: { userId: user.id, paymentId: paid.id, amountCents: 1000, reason: "Refused by the bank", status: "failed" } });
  const row = (status, raw, cents) =>
    prisma.payment.create({ data: { userId: user.id, provider: "stripe", providerId: `cs_test_${randomUUID()}`, amountCents: cents, status, raw } });
  await row("PENDING", { checkoutUrl: "http://127.0.0.1:3198/pay/cs_test_fixture" }, 5100);
  await row("FAILED", { reason: "cancelled_by_customer" }, 5200);
  await row("FAILED", { reason: "checkout_expired" }, 5300);
  await row("FAILED", { reason: "payment_failed" }, 5400);
  await row("REFUNDED", {}, 5500);

  const page = await readPage(client, "/wallet");
  assert.match(page.text, /€200\.00 Paid Receipt/);
  assert.match(page.html, /href="http:\/\/127\.0\.0\.1:3198\/receipts\/fixture"[^>]*rel="noopener noreferrer"/);
  assert.match(page.text, /€51\.00 Not paid yet Finish payment/);
  assert.match(page.html, /href="http:\/\/127\.0\.0\.1:3198\/pay\/cs_test_fixture"/);
  assert.match(page.text, /€52\.00 Cancelled/);
  assert.match(page.text, /€53\.00 Expired, not paid/);
  assert.match(page.text, /€54\.00 Not completed/);
  assert.match(page.text, /€55\.00 Refunded/);
  assert.match(page.text, /Available now €200\.00/, "only the paid one counts");

  await prisma.refund.create({ data: { userId: user.id, paymentId: paid.id, amountCents: 3000, reason: "Customer asked", status: "succeeded" } });
  assert.match((await readPage(client, "/wallet")).text, /€200\.00 Paid, partly refunded/);
});

test("a customer only ever sees their own money", async () => {
  const mine = await customer({ verifiedDomain: true });
  const theirs = await customer({ verifiedDomain: true });
  await addLot(mine.user.id, 5000);
  await addLot(theirs.user.id, 7700);
  const theirRun = await heldRun({ userId: theirs.user.id, domain: theirs.domain, budgetCents: 6600 });
  await prisma.payment.create({
    data: { userId: theirs.user.id, provider: "stripe", providerId: `cs_test_${randomUUID()}`, amountCents: 8800, status: "PENDING", raw: { checkoutUrl: "http://127.0.0.1:3198/pay/theirs" } },
  });

  for (const path of ["/wallet", "/wallet?ledger=1", `/wallet?topup=success&payment=${randomUUID()}`]) {
    const page = await readPage(mine.client, path);
    assert.match(page.text, /Available now €50\.00/, path);
    for (const foreign of ["€77.00", "€66.00", "€88.00", theirs.domain.hostname, theirRun.id, "pay/theirs"]) {
      assert.equal(page.html.includes(foreign), false, `${path} does not show ${foreign}`);
    }
  }
});
