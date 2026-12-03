// The account lifecycle, scenarios S3b and S3a of docs/SIMULATION-OPEN-DECISIONS.md. Both are
// staff-assisted and audited.
//
// S3b, a change of the sign-in address (decision D5). The customer asks while signed in, which proves
// the old mailbox, or staff with the Ops role log the request, and then a link mailed to the old address
// proves it. A link mailed to the new address proves the new one. Staff with the Ops role then apply the
// change on the customer page, in one go: the account's address, the address of its Stripe Customer (the
// billing profile lives at Stripe since S3f) and the end of every session. An address that belongs to
// another account is never used. The old address reads "The sign-in address of your account was changed
// to m***@new.test on <date>. If this was not you, contact <abuse address>." and the new address gets a
// notice too. Issued invoices stay exactly as Stripe issued them.
//
// S3a, the deletion of an account (decisions D4 and D11). The customer presses "Delete account" on
// /account, or staff with the Ops role log the request: the account is DELETE_REQUESTED and the page says
// "Your account is scheduled for deletion on <date 7 days later>. Sign in before then to cancel.", with a
// button to cancel while signed in. Staff export the customer's data, record their checks (mailbox control,
// open runs, abuse cases, invoices) and the decision about unused credit: purchased credit goes back to the
// card when it is at least $50 and no abuse case is open, otherwise it is forfeited and the ledger says why;
// the owner (the Admin role) may override, and a refund above $100 waits for a second admin. After the 7
// days the accounts job deletes domains, runs, reports with their files and keys, zeroes the wallet and
// removes the personal data of the account row, which stays, anonymised, for what must be kept: invoices,
// credit notes, payments, refunds and ledger rows with a legal-basis flag of 7 years, ownership proofs and
// run authorizations with one of 2 years. The old address reads "Your account has been deleted. Invoices
// are kept for tax law; security logs for two years. Your reports are gone."

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { adminClient, captureForms, opsClient, pickForm, replayForm, supportClient } from "../support/admin.mjs";
import { disconnect, prisma } from "../support/db.mjs";
import { APP_ENV, TEST } from "../support/env.mjs";
import { createCustomer, createSealedReport, createUserKey, unique, uniqueEmail } from "../support/factories.mjs";
import { Client, waitForApp } from "../support/http.mjs";
import { runJob } from "../support/jobs.mjs";
import { inbox, linkFrom, waitForMail } from "../support/mail.mjs";
import { openSignInLink, requestSignInLink, signInLinkFrom, signInWithMagicLink } from "../support/mail-area.mjs";
import { SKIP_NO_CHECKOUT, assertBooks, fakeSessionFor, fakeStripe, postForm, readPage } from "../support/money.mjs";

const ABUSE = (APP_ENV.ABUSE_EMAIL || "abuse@hackmywebsite.ai").trim();
const OPS_ACTOR = `admin:${TEST.opsEmail}`;
const ADMIN_ACTOR = `admin:${TEST.adminEmail}`;
const DUTCH_CONSUMER = { country: "NL", name: "Jan Jansen", line1: "Damrak 1", postalCode: "1012 LG", city: "Amsterdam" };
const DAY = 24 * 60 * 60 * 1000;
const DELETED_TEXT = "Your account has been deleted. Invoices are kept for tax law; security logs for two years. Your reports are gone.";

let ops;
const made = { users: [], tickets: [] };

before(async () => {
  await waitForApp();
  ops = await opsClient();
});

after(async () => {
  if (made.tickets.length) await prisma.abuseTicket.deleteMany({ where: { id: { in: made.tickets } } }).catch((error) => console.error("cleanup failed", error));
  for (const userId of made.users) await removeAccount(userId).catch((error) => console.error("cleanup failed", error));
  await disconnect();
});

/** Everything a test account of this file left behind. */
async function removeAccount(userId) {
  await prisma.moneyApproval.deleteMany({ where: { userId } });
  await prisma.auditLog.deleteMany({ where: { OR: [{ userId }, { target: `user:${userId}` }] } });
  await prisma.creditNote.deleteMany({ where: { userId } });
  await prisma.invoice.deleteMany({ where: { userId } });
  await prisma.run.deleteMany({ where: { userId } });
  await prisma.runAuthorization.deleteMany({ where: { userId } });
  await prisma.ownershipProof.deleteMany({ where: { userId } });
  await prisma.user.deleteMany({ where: { id: userId } });
}

async function customer(prefix, options = {}) {
  const created = await createCustomer({ email: uniqueEmail(prefix), ...options });
  made.users.push(created.user.id);
  return created;
}

/** A new address at another domain, as the scenario's example has it: m***@new.test. */
const movedTo = (prefix = "moved") => `${unique(prefix)}@new.test`;
/** The mask of the notices, written independently of the app: first letter, three stars, the domain. */
const mask = (address) => `${address.slice(0, 1)}***@${address.split("@")[1]}`;
const today = () => new Date().toISOString().slice(0, 10);
const re = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const customerPage = (userId) => `/admin/customers/${userId}`;
const signedOut = async (client) => ((await client.session())?.user ?? null) === null;

/** The link in a confirmation mail. */
function confirmLinkFrom(message) {
  return linkFrom(message, /https?:\/\/[^\s"<]+\/confirm-address\?token=[A-Za-z0-9_-]+/);
}

/** Open a confirmation link in a browser of its own and press the button, as the owner of that mailbox does. */
async function confirmByLink(link) {
  return new Client().submitActionForm(link, "data-confirm-address");
}

/** A server-action form of the customer page, as `client` sees it. */
async function staffForm(client, userId, pick) {
  const forms = await captureForms(client, customerPage(userId));
  return pickForm(forms, (form) => form.isAction && (typeof pick === "function" ? pick(form) : form.html.includes(pick)));
}

async function latestRequest(userId) {
  return prisma.emailChangeRequest.findFirstOrThrow({ where: { userId }, orderBy: { createdAt: "desc" } });
}

async function addressChangeAudit(userId) {
  const rows = await prisma.auditLog.findMany({
    where: { target: `user:${userId}`, action: { startsWith: "account.email." } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  return rows;
}

/** Press "top up" for an amount and return our payment and the session the fake Stripe server has for it. */
async function startCheckout(client, user, cents) {
  const before = await prisma.payment.findMany({ where: { userId: user.id }, select: { id: true } });
  const result = await postForm(client, "/wallet", 'name="amountCents"', { amountCents: cents });
  assert.equal(result.status, 303, "the top-up form answers with a redirect");
  const payment = await prisma.payment.findFirstOrThrow({
    where: { userId: user.id, amountCents: cents, id: { notIn: before.map((row) => row.id) } },
    orderBy: { createdAt: "desc" },
  });
  const session = await fakeSessionFor(payment.id);
  assert.ok(session, "the fake Stripe server has a session for our payment");
  return { payment, session };
}

function pay(session, buyer = {}) {
  return fakeStripe(`/__sessions/${session.id}/complete`, { method: "POST", body: { buyer } });
}

async function sha256Of(url) {
  const response = await fetch(url);
  assert.equal(response.status, 200, `the document at ${url} can be fetched`);
  return createHash("sha256").update(Buffer.from(await response.arrayBuffer())).digest("hex");
}

/** Every recorded invoice of an account, every column, in a stable order. */
async function invoiceRows(userId) {
  const rows = await prisma.invoice.findMany({ where: { userId }, orderBy: { id: "asc" } });
  return JSON.parse(JSON.stringify(rows));
}

// ======================================================================= S3b

test(
  "S3b: a signed-in customer changes the sign-in address: the new mailbox confirms, Ops applies it in one go, the old link and every session stop working, issued invoices stay as they are, and both addresses are told",
  { skip: SKIP_NO_CHECKOUT },
  async () => {
    const { user, domain } = await customer("s3b-old", { verifiedDomain: true });
    const oldEmail = user.email;
    const newEmail = movedTo("moved");
    const client = new Client();
    await client.loginAs(oldEmail);

    // A paid top-up with its Stripe invoice: the account has a Stripe Customer and an invoice that must not change.
    const { session } = await startCheckout(client, user, 10_000);
    const paid = await pay(session, DUTCH_CONSUMER);
    assert.equal(paid.results.find((result) => result.type === "checkout.session.completed")?.body?.result, "credited");
    const stripeCustomerId = (await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).stripeCustomerId;
    assert.ok(stripeCustomerId, "the account has its Stripe Customer");
    const invoicesBefore = await invoiceRows(user.id);
    assert.equal(invoicesBefore.length, 1, "one invoice before the change");
    assert.ok(invoicesBefore[0].pdfSha256, "with the hash of its PDF");
    // A sealed report, so a delivery code can be asked for after the change.
    const key = await createUserKey(user.id, `s3b passphrase ${unique("k")}`);
    const sealed = await createSealedReport({ user, domain, key });

    // A copy of the session cookie, and a sign-in link for the old address that nobody uses before the change.
    const copy = new Client();
    copy.cookies = new Map(client.cookies);
    const linkSince = Date.now();
    await requestSignInLink(new Client(), oldEmail);
    const oldLink = signInLinkFrom(await waitForMail({ to: oldEmail, subject: "sign-in link", since: linkSince }));
    assert.ok(oldLink, "a sign-in link for the old address");

    // 1. The customer asks on the Account page, signed in: that session proves the old mailbox.
    const since = Date.now();
    const asked = await postForm(client, "/account", 'name="newEmail"', { newEmail });
    assert.equal(asked.status, 303);
    assert.equal(asked.location, "/account?ok=email-requested");
    const request = await latestRequest(user.id);
    assert.deepEqual(
      [request.status, request.source, request.oldEmail, request.newEmail, request.oldProof, request.requestedBy],
      ["pending", "customer", oldEmail, newEmail, "session", `customer:${oldEmail}`],
    );
    assert.ok(request.oldConfirmedAt, "the old mailbox counts as proven by the session");
    assert.equal(request.newConfirmedAt, null, "the new one is not proven yet");
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).email, oldEmail, "nothing changed yet");

    // The new address gets a link; the old address is told that a change was asked for, with the new address masked.
    const confirmMail = await waitForMail({ to: newEmail, subject: "Confirm your new sign-in address", since });
    const link = confirmLinkFrom(confirmMail);
    assert.ok(link && link.startsWith(`${TEST.appUrl}/confirm-address?token=`), `the link points at this app, got ${link}`);
    const token = new URL(link).searchParams.get("token");
    assert.ok(!JSON.stringify(request).includes(token), "only a hash of the token is stored");
    const heads = await waitForMail({ to: oldEmail, subject: "A change of your sign-in address was requested", since });
    assert.ok(heads.text.includes(mask(newEmail)), "the old address reads the new one masked");
    assert.ok(!heads.text.includes(newEmail), "and never in full");

    const waiting = await readPage(client, "/account");
    assert.match(waiting.text, new RegExp(`We mailed a confirmation link to ${re(newEmail)}`));

    // Staff see the request, but there is nothing to apply until the new mailbox is proven.
    const staffBefore = await readPage(ops, customerPage(user.id));
    assert.match(staffBefore.html, /data-email-change="pending"/);
    assert.ok(!staffBefore.html.includes("data-apply-email-change"), "no apply form before both mailboxes are proven");

    // 2. The owner of the new mailbox opens the link (looking changes nothing) and confirms.
    const visitor = new Client();
    const looked = await readPage(visitor, link);
    assert.equal(looked.status, 200);
    assert.match(looked.text, /Confirm your new sign-in address/);
    assert.equal((await prisma.emailChangeRequest.findUniqueOrThrow({ where: { id: request.id } })).status, "pending", "opening the link confirms nothing");
    const confirmed = await visitor.submitActionForm(link, "data-confirm-address");
    assert.equal(confirmed.status, 303);
    assert.equal(confirmed.location, "/confirm-address?done=ready");
    const ready = await prisma.emailChangeRequest.findUniqueOrThrow({ where: { id: request.id } });
    assert.equal(ready.status, "ready");
    assert.ok(ready.newConfirmedAt);
    assert.equal(ready.newTokenHash, null, "the link works once");
    assert.match((await readPage(new Client(), link)).text, /This link no longer works/);

    // 3. Support reads the request and is given no button; a forged post is refused. Ops applies it.
    const applyForm = await staffForm(ops, user.id, "data-apply-email-change");
    const support = await supportClient();
    assert.ok(!(await readPage(support, customerPage(user.id))).html.includes("data-apply-email-change"), "Support is shown no apply form");
    const refused = await replayForm(support, applyForm, { confirm: true });
    assert.equal(refused.status, 303);
    assert.match(refused.location || "", /^\/admin\/not-allowed\?action=account\.email\.apply/);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).email, oldEmail, "Support changed nothing");

    const changedAt = Date.now();
    const applied = await replayForm(ops, applyForm, { confirm: true });
    assert.equal(applied.status, 303);
    assert.equal(applied.location, `${customerPage(user.id)}?ok=email-changed#sign-in-address`);
    const moved = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    assert.equal(moved.email, newEmail, "the account has the new address");
    assert.ok(moved.sessionsValidFrom && moved.sessionsValidFrom.getTime() >= changedAt - 2000, "every session of the account is revoked");
    assert.equal(moved.stripeCustomerId, stripeCustomerId, "and keeps its Stripe Customer");
    const done = await prisma.emailChangeRequest.findUniqueOrThrow({ where: { id: request.id } });
    assert.deepEqual([done.status, done.decidedBy], ["applied", OPS_ACTOR]);

    // The billing profile at Stripe has the new address; issued invoices did not change.
    const state = await fakeStripe("/__state");
    assert.equal(state.customers.find((entry) => entry.id === stripeCustomerId)?.email, newEmail, "the Stripe Customer has the new address");
    assert.deepEqual(await invoiceRows(user.id), invoicesBefore, "the invoice rows are unchanged");
    assert.equal(await sha256Of(invoicesBefore[0].pdfUrl), invoicesBefore[0].pdfSha256, "the invoice file hash is unchanged");

    // No duplicate account: the account moved, nothing was created.
    assert.equal(await prisma.user.count({ where: { email: oldEmail } }), 0);
    assert.equal(await prisma.user.count({ where: { email: newEmail } }), 1);

    // Every session has ended, the copied cookie too.
    assert.ok(await signedOut(client), "the customer's own session ended");
    assert.ok(await signedOut(copy), "a copied cookie is dead too");
    const dashboard = await copy.fetch("/dashboard");
    assert.ok([302, 303, 307].includes(dashboard.status), `GET /dashboard answered ${dashboard.status}`);
    assert.match(dashboard.headers.get("location") || "", /\/login/);

    // The old sign-in link no longer signs in, and opens no new account for the old address.
    const stranger = new Client();
    const opened = await openSignInLink(stranger, oldLink);
    assert.equal(opened.confirmed, false, "the old link offers no sign-in");
    const replay = await stranger.fetch(`/api/auth/callback/resend${new URL(oldLink).search}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", origin: stranger.baseUrl },
      body: "",
    });
    assert.match(replay.headers.get("location") || "", /\/login\?error=Verification$/, "and the sign-in callback refuses it");
    assert.ok(await signedOut(stranger));
    assert.equal(await prisma.user.count({ where: { email: oldEmail } }), 0, "the old link made no new account");

    // 4. Both addresses are told.
    const notice = await waitForMail({ to: oldEmail, subject: "The sign-in address of your account was changed", since: changedAt });
    const sentence = `The sign-in address of your account was changed to ${mask(newEmail)} on ${today()}. If this was not you, contact ${ABUSE}.`;
    assert.ok(notice.text.includes(sentence), `the old address reads exactly: ${sentence}`);
    assert.ok(!notice.text.includes(newEmail), "the new address only masked");
    const welcome = await waitForMail({ to: newEmail, subject: "This is now the sign-in address of your account", since: changedAt });
    assert.match(welcome.text, /Sign-in links, notices and report codes come here from now on\./);

    // 5. A sign-in link for the new address opens the same account.
    const fresh = new Client();
    await signInWithMagicLink(fresh, newEmail, { waitForMail });
    const session2 = await fresh.session();
    assert.equal(session2?.user?.email, newEmail);
    assert.equal(session2?.user?.id, user.id, "the same account, not a new one");
    assert.match((await readPage(fresh, "/account")).text, new RegExp(`You sign in with ${re(newEmail)}`));
    assert.equal(await prisma.user.count({ where: { email: newEmail } }), 1);

    // Delivery codes go to the new address only.
    const reissueSince = Date.now();
    const reissue = await staffForm(ops, user.id, (form) => form.html.includes('name="runId"') && form.html.includes(`value="${sealed.run.id}"`));
    const reissued = await replayForm(ops, reissue, { confirm: true });
    assert.match(reissued.location || "", /ok=reissue-sent/);
    await waitForMail({ to: newEmail, subject: `New delivery code for ${domain.hostname}`, since: reissueSince });
    assert.equal((await inbox({ to: oldEmail, since: reissueSince })).length, 0, "nothing more for the old address");

    // The next checkout bills the same Stripe Customer with its current details; the issued invoice still did not change.
    const next = await startCheckout(fresh, user, 5_000);
    assert.equal(next.session.customer, stripeCustomerId, "the next checkout is for the same Stripe Customer");
    const second = await pay(next.session);
    assert.equal(second.invoice.customer_email, newEmail, "the next invoice carries the new address");
    assert.deepEqual(
      JSON.parse(JSON.stringify(await prisma.invoice.findUniqueOrThrow({ where: { id: invoicesBefore[0].id } }))),
      invoicesBefore[0],
      "the first invoice is still as it was issued",
    );

    // The audit trail: the request, the proof of the new mailbox and the change, which names both addresses.
    const rows = await addressChangeAudit(user.id);
    assert.deepEqual(
      rows.map((row) => [row.action, row.actor]),
      [
        ["account.email.request", `customer:${oldEmail}`],
        ["account.email.confirm", `customer:${newEmail}`],
        ["account.email.change", OPS_ACTOR],
      ],
    );
    const change = rows.at(-1);
    assert.deepEqual(
      [change.meta.requestId, change.meta.from, change.meta.to, change.meta.stripe, change.meta.sessionsRevoked],
      [request.id, oldEmail, newEmail, "updated", true],
    );
  },
);

test("S3b: an address that already belongs to another account is never used: the form says nothing, the link says so, staff are told at once, a forced apply changes nothing", async () => {
  const { user } = await customer("s3b-a");
  const { user: other } = await customer("s3b-b");
  const client = new Client();
  await client.loginAs(user.email);

  // The form answers the same as for any address: it tells nobody which addresses have an account.
  const since = Date.now();
  const asked = await postForm(client, "/account", 'name="newEmail"', { newEmail: other.email });
  assert.equal(asked.location, "/account?ok=email-requested");
  const request = await latestRequest(user.id);

  // The owner of that mailbox learns it at the link, where nothing can be confirmed.
  const link = confirmLinkFrom(await waitForMail({ to: other.email, subject: "Confirm your new sign-in address", since }));
  const page = await readPage(new Client(), link);
  assert.equal(page.status, 200);
  assert.match(page.text, /This address already belongs to an account, so it cannot become the sign-in address of another account\./);
  assert.ok(!page.html.includes("data-confirm-address"), "nothing to confirm");
  assert.equal((await prisma.emailChangeRequest.findUniqueOrThrow({ where: { id: request.id } })).status, "pending");

  // Staff who log the same change are refused at once, and so is a staff address.
  const logForm = await staffForm(ops, user.id, "data-log-email-change");
  const logged = await replayForm(ops, logForm, { newEmail: other.email, reason: "The customer asked by phone, checked", confirm: true });
  assert.equal(logged.location, `${customerPage(user.id)}?error=email-taken#sign-in-address`);
  const staffAddress = await replayForm(ops, logForm, { newEmail: TEST.supportEmail, reason: "The customer asked by phone, checked", confirm: true });
  assert.equal(staffAddress.location, `${customerPage(user.id)}?error=email-staff#sign-in-address`);

  // A request that reached "ready" anyway (forced here) is not applied onto an address that is taken.
  await prisma.emailChangeRequest.update({ where: { id: request.id }, data: { status: "ready", newConfirmedAt: new Date(), newTokenHash: null } });
  const apply = await staffForm(ops, user.id, "data-apply-email-change");
  const refused = await replayForm(ops, apply, { confirm: true });
  assert.equal(refused.location, `${customerPage(user.id)}?error=email-taken#sign-in-address`);
  assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).email, user.email, "the account keeps its address");
  assert.equal(await prisma.user.count({ where: { email: other.email } }), 1, "one account for that address, no duplicate");
  assert.equal((await prisma.emailChangeRequest.findUniqueOrThrow({ where: { id: request.id } })).status, "ready", "the request waits until staff cancel it");

  // A customer asks for three changes in 24 hours at most.
  for (let attempt = 0; attempt < 2; attempt++) {
    const more = await postForm(client, "/account", 'name="newEmail"', { newEmail: movedTo("again") });
    assert.equal(more.location, "/account?ok=email-requested", `request ${attempt + 2} is accepted`);
  }
  const fourth = await postForm(client, "/account", 'name="newEmail"', { newEmail: movedTo("again") });
  assert.equal(fourth.location, "/account?error=email-limit");
  assert.equal(await prisma.emailChangeRequest.count({ where: { userId: user.id } }), 3);
  assert.equal(await prisma.emailChangeRequest.count({ where: { userId: user.id, status: { in: ["pending", "ready"] } } }), 1, "a new request replaces the open one");
});

test("S3b: staff log a change for a customer: both mailboxes confirm by link, a lapsed request is not applied, and the customer can cancel", async () => {
  const { user } = await customer("s3b-log");
  const newEmail = movedTo("logged");

  const since = Date.now();
  const logForm = await staffForm(ops, user.id, "data-log-email-change");
  const logged = await replayForm(ops, logForm, { newEmail, reason: "The customer mailed support from the account address", confirm: true });
  assert.equal(logged.location, `${customerPage(user.id)}?ok=email-logged#sign-in-address`);
  const request = await latestRequest(user.id);
  assert.deepEqual([request.status, request.source, request.requestedBy, request.oldConfirmedAt], ["pending", "staff", OPS_ACTOR, null]);

  // Both mailboxes get a link.
  const toOld = await waitForMail({ to: user.email, subject: "Confirm the change of your sign-in address", since });
  assert.ok(toOld.text.includes(mask(newEmail)) && !toOld.text.includes(newEmail), "the old address reads the new one masked");
  const toNew = await waitForMail({ to: newEmail, subject: "Confirm your new sign-in address", since });

  // The new mailbox first: the change still waits for the old one.
  const first = await confirmByLink(confirmLinkFrom(toNew));
  assert.equal(first.location, "/confirm-address?done=new");
  assert.equal((await prisma.emailChangeRequest.findUniqueOrThrow({ where: { id: request.id } })).status, "pending");
  assert.ok(!(await readPage(ops, customerPage(user.id))).html.includes("data-apply-email-change"), "still nothing to apply");

  const second = await confirmByLink(confirmLinkFrom(toOld));
  assert.equal(second.location, "/confirm-address?done=ready");
  const ready = await prisma.emailChangeRequest.findUniqueOrThrow({ where: { id: request.id } });
  assert.deepEqual([ready.status, ready.oldProof], ["ready", "link"]);

  // A request that lapsed is not applied, even with a form taken while it was ready.
  const apply = await staffForm(ops, user.id, "data-apply-email-change");
  await prisma.emailChangeRequest.update({ where: { id: request.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
  const lapsed = await replayForm(ops, apply, { confirm: true });
  assert.equal(lapsed.location, `${customerPage(user.id)}?error=email-lapsed#sign-in-address`);
  assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).email, user.email);

  // The customer sees the open request on the Account page and cancels it.
  await prisma.emailChangeRequest.update({ where: { id: request.id }, data: { expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000) } });
  const client = new Client();
  await client.loginAs(user.email);
  const account = await readPage(client, "/account");
  assert.match(account.text, /Both addresses are confirmed\. Our staff complete the change next\./);
  const cancelled = await postForm(client, "/account", "data-cancel-email-change");
  assert.equal(cancelled.location, "/account?ok=email-cancelled");
  assert.equal((await prisma.emailChangeRequest.findUniqueOrThrow({ where: { id: request.id } })).status, "cancelled");
  assert.ok(!(await readPage(ops, customerPage(user.id))).html.includes("data-apply-email-change"), "nothing left to apply");
  assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).email, user.email, "nothing changed");

  const rows = await addressChangeAudit(user.id);
  assert.deepEqual(
    rows.map((row) => [row.action, row.actor, row.meta.side ?? null]),
    [
      ["account.email.request", OPS_ACTOR, null],
      ["account.email.confirm", `customer:${newEmail}`, "new"],
      ["account.email.confirm", `customer:${user.email}`, "old"],
      ["account.email.cancel", `customer:${user.email}`, null],
    ],
  );
});

// ======================================================================= S3a

/** "2026-12-09": the day of a moment in UTC, written independently of the app. */
const day = (date) => new Date(date).toISOString().slice(0, 10);
const scheduledSentence = (date) => `Your account is scheduled for deletion on ${day(date)}. Sign in before then to cancel.`;
const settle = (ms = 900) => new Promise((resolve) => setTimeout(resolve, ms));
/** Years between now and a moment, as a decimal. */
const yearsAhead = (date) => (new Date(date).getTime() - Date.now()) / (365.25 * DAY);

async function latestDeletion(userId) {
  return prisma.accountDeletion.findFirstOrThrow({ where: { userId }, orderBy: { createdAt: "desc" } });
}

/** The customer's data as staff download it: a JSON file. */
async function exportAs(client, userId) {
  const response = await client.fetch(`/admin/customers/${userId}/export`);
  return {
    status: response.status,
    location: response.headers.get("location") || "",
    type: response.headers.get("content-type") || "",
    disposition: response.headers.get("content-disposition") || "",
    body: await response.text(),
  };
}

/** The 7 days are over: the end of the cooling-off period is moved into the past. */
async function coolingOffPassed(deletionId) {
  await prisma.accountDeletion.update({ where: { id: deletionId }, data: { scheduledFor: new Date(Date.now() - 60_000) } });
}

async function accountsJob() {
  const answer = await runJob("accounts");
  assert.equal(answer.status, 200, `the accounts job ran: ${JSON.stringify(answer.body)}`);
  return answer.body;
}

async function deletionAudit(userId) {
  return prisma.auditLog.findMany({ where: { target: `user:${userId}`, action: { startsWith: "account.delete." } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
}

async function statusOf(userId) {
  return (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).status;
}

/** Export, then record the checks, as staff do before a decision. */
async function checkAsStaff(userId, mailbox) {
  const exported = await exportAs(ops, userId);
  assert.equal(exported.status, 200, "the export downloads");
  const verify = await staffForm(ops, userId, "data-verify-deletion");
  const verified = await replayForm(ops, verify, { mailbox, note: "Checked before the deletion", confirm: true });
  assert.equal(verified.location, `${customerPage(userId)}?ok=deletion-verified#deletion`);
}

test("S3a: a customer asks for deletion: it is scheduled 7 days ahead with the scenario's sentence, top-ups pause, and the customer cancels it while signed in", async () => {
  const { user } = await customer("s3a-cancel", { balanceCents: 6_000 });
  const client = new Client();
  await client.loginAs(user.email);

  // The button needs the tick.
  const unticked = await postForm(client, "/account", "data-delete-account", {});
  assert.equal(unticked.location, "/account?error=delete-confirm");
  assert.equal(await statusOf(user.id), "ACTIVE");

  const since = Date.now();
  const asked = await postForm(client, "/account", "data-delete-account", { confirm: "on" });
  assert.equal(asked.status, 303);
  assert.equal(asked.location, "/account?ok=delete-requested");
  const deletion = await latestDeletion(user.id);
  assert.deepEqual([deletion.status, deletion.source, deletion.requestedBy], ["requested", "customer", `customer:${user.email}`]);
  assert.ok(Math.abs(deletion.scheduledFor.getTime() - deletion.requestedAt.getTime() - 7 * DAY) < 2000, "7 days of cooling-off");
  assert.equal(day(deletion.scheduledFor), day(Date.now() + 7 * DAY));
  assert.equal(await statusOf(user.id), "DELETE_REQUESTED");

  // The page says exactly when, and how to cancel; the account address reads the same sentence.
  const sentence = scheduledSentence(deletion.scheduledFor);
  const page = await readPage(client, "/account");
  assert.ok(page.text.includes(sentence), `the page says: ${sentence}`);
  assert.ok(page.html.includes("data-cancel-deletion"), "with a way to cancel");
  const mail = await waitForMail({ to: user.email, subject: "Your account is scheduled for deletion", since });
  assert.ok(mail.text.includes(sentence), "the mail says the same");

  // Nothing new is bought while the deletion is scheduled.
  const topup = await postForm(client, "/wallet", 'name="amountCents"', { amountCents: 5_000 });
  assert.equal(topup.location, "/wallet?error=deletion");

  // Cancelled within the 7 days, signed in.
  const cancelSince = Date.now();
  const cancelled = await postForm(client, "/account", "data-cancel-deletion");
  assert.equal(cancelled.location, "/account?ok=delete-cancelled");
  assert.equal(await statusOf(user.id), "ACTIVE");
  const closed = await prisma.accountDeletion.findUniqueOrThrow({ where: { id: deletion.id } });
  assert.deepEqual([closed.status, closed.cancelledBy], ["cancelled", `customer:${user.email}`]);
  await waitForMail({ to: user.email, subject: "The deletion of your account is cancelled", since: cancelSince });
  assert.ok((await readPage(client, "/account")).html.includes("data-delete-account"), "the page offers deletion again");

  // After the 7 days the accounts job leaves a cancelled request alone.
  await coolingOffPassed(deletion.id);
  await accountsJob();
  const kept = await prisma.user.findUniqueOrThrow({ where: { id: user.id }, include: { wallet: true } });
  assert.deepEqual([kept.status, kept.email, kept.wallet.balanceCents], ["ACTIVE", user.email, 6_000]);

  assert.deepEqual(
    (await deletionAudit(user.id)).map((row) => [row.action, row.actor]),
    [
      ["account.delete.request", `customer:${user.email}`],
      ["account.delete.cancel", `customer:${user.email}`],
    ],
  );
});

test(
  "S3a: staff export, check and decide, unused credit goes back through a credit note, and after 7 days the account is deleted: sessions, domains, runs, the report file and keys gone, invoices and the ledger kept with their legal basis",
  { skip: SKIP_NO_CHECKOUT },
  async () => {
    const { user, domain } = await customer("s3a-full", { verifiedDomain: true });
    const email = user.email;
    const client = new Client();
    await client.loginAs(email);

    // A paid top-up of $80 with its Stripe invoice: purchased credit of at least $50.
    const { session } = await startCheckout(client, user, 8_000);
    const paid = await pay(session, DUTCH_CONSUMER);
    assert.equal(paid.results.find((result) => result.type === "checkout.session.completed")?.body?.result, "credited");
    const [invoice] = await invoiceRows(user.id);
    assert.ok(invoice, "the top-up has its invoice");
    // A finished run with its sealed report on disk, the authorization it was queued with, and a report key.
    const key = await createUserKey(user.id, `s3a passphrase ${unique("k")}`);
    const sealed = await createSealedReport({ user, domain, key });
    await prisma.run.update({ where: { id: sealed.run.id }, data: { egressIp: "198.51.100.200", egressRange: "198.51.100.200/32" } });
    await prisma.runAuthorization.create({
      data: {
        runId: sealed.run.id,
        userId: user.id,
        accountEmail: email,
        hostname: domain.hostname,
        url: sealed.run.url,
        tier: "RECON",
        mode: "RECON",
        statementVersion: "test-1",
        statementHash: "0".repeat(64),
        statement: "Fixture statement",
        ownership: {},
      },
    });
    assert.ok(fs.existsSync(sealed.bundle.storageKey), "the sealed file is on disk");
    const copy = new Client();
    copy.cookies = new Map(client.cookies);

    // 1. The customer asks.
    const asked = await postForm(client, "/account", "data-delete-account", { confirm: "on" });
    assert.equal(asked.location, "/account?ok=delete-requested");
    const deletion = await latestDeletion(user.id);

    // 2. Staff record their checks, after the export. Support reads and is given no form.
    const page = customerPage(user.id);
    const support = await supportClient();
    const supportView = await readPage(support, page);
    assert.match(supportView.html, /data-deletion="requested"/);
    assert.ok(!supportView.html.includes("data-verify-deletion") && !supportView.html.includes("data-decide-deletion"), "Support changes nothing");
    const verify = await staffForm(ops, user.id, "data-verify-deletion");
    const early = await replayForm(ops, verify, { mailbox: "session", note: "Asked from the signed-in account", confirm: true });
    assert.equal(early.location, `${page}?error=deletion-export#deletion`, "the checks come after the export");

    const refusedExport = await exportAs(support, user.id);
    assert.ok([302, 303, 307].includes(refusedExport.status), `Support cannot export (${refusedExport.status})`);
    assert.match(refusedExport.location, /^\/admin\/not-allowed\?action=account\.export/);
    const exported = await exportAs(ops, user.id);
    assert.equal(exported.status, 200);
    assert.match(exported.type, /application\/json/);
    assert.match(exported.disposition, /^attachment; filename="account-/);
    const data = JSON.parse(exported.body);
    assert.equal(data.account.email, email);
    assert.ok(data.domains.some((entry) => entry.hostname === domain.hostname), "the domains");
    assert.ok(data.runs.some((entry) => entry.id === sealed.run.id), "the runs");
    assert.ok(data.invoices.some((entry) => entry.number === invoice.number), "the invoices");
    assert.ok(data.ledger.length >= 1 && data.payments.length === 1, "the money");
    for (const secret of ["Fixture finding", key.encryptedPrivateKey.slice(0, 40), key.kdfSalt, sealed.delivery.codeHmac, sealed.delivery.tokenHash]) {
      assert.ok(!exported.body.includes(secret), "no findings, no key material, no delivery secret");
    }

    const verified = await replayForm(ops, verify, { mailbox: "session", note: "Asked from the signed-in account", confirm: true });
    assert.equal(verified.location, `${page}?ok=deletion-verified#deletion`);

    // 3. The decision: $80 of purchased credit and no abuse case, so it goes back to the card.
    assert.match((await readPage(ops, page)).text, /The rule: refund \$80\.00 to the card\./);
    const decide = await staffForm(ops, user.id, "data-decide-deletion");
    const decided = await replayForm(ops, decide, { confirm: true });
    assert.equal(decided.location, `${page}?ok=deletion-refunded#deletion`);
    await settle(1500);
    const refund = await prisma.refund.findFirstOrThrow({ where: { userId: user.id } });
    assert.deepEqual([refund.status, refund.amountCents], ["succeeded", 8_000]);
    const note = await prisma.creditNote.findFirstOrThrow({ where: { userId: user.id } });
    assert.equal(note.refundId, refund.id, "the refund is a credit note on the invoice (S3f)");
    const refundRow = await prisma.ledgerEntry.findFirstOrThrow({ where: { userId: user.id, kind: "REFUND" } });
    assert.equal(refundRow.amountCents, -8_000, "the wallet refund ledger entry");

    // 4. Nothing is deleted before the 7 days are over.
    await accountsJob();
    assert.equal(await statusOf(user.id), "DELETE_REQUESTED");

    await coolingOffPassed(deletion.id);
    const doneSince = Date.now();
    await accountsJob();

    // The account row stays for what must be kept, without personal data.
    const gone = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    assert.deepEqual(
      [gone.status, gone.email, gone.name, gone.image, gone.emailVerified, gone.stripeCustomerId],
      ["DELETED", null, null, null, null, null],
    );
    assert.ok(gone.deletedAt && gone.sessionsValidFrom, "deleted, with every session revoked");
    assert.equal(await prisma.user.count({ where: { email } }), 0, "no account row has the address");

    // Every session ended.
    assert.ok(await signedOut(client), "the customer's session ended");
    assert.ok(await signedOut(copy), "a copied cookie is dead too");

    // Domains, runs, the report with its file on disk, and the keys are gone.
    assert.equal(await prisma.domain.count({ where: { OR: [{ userId: user.id }, { hostname: domain.hostname }] } }), 0);
    assert.equal(await prisma.run.count({ where: { OR: [{ userId: user.id }, { host: domain.hostname }, { id: sealed.run.id }] } }), 0);
    assert.equal(await prisma.reportBundle.count({ where: { id: sealed.bundle.id } }), 0);
    assert.ok(!fs.existsSync(sealed.bundle.storageKey), "the report bundle is physically gone");
    assert.equal(await prisma.userKey.count({ where: { userId: user.id } }), 0);
    assert.equal(await prisma.deliveryCode.count({ where: { userId: user.id } }), 0);

    // Invoices, the credit note, payments, refunds and ledger rows stay, flagged for tax law for 7 years.
    const invoices = await prisma.invoice.findMany({ where: { userId: user.id } });
    assert.deepEqual(invoices.map((row) => [row.id, row.number, row.pdfSha256]), [[invoice.id, invoice.number, invoice.pdfSha256]], "the invoice rows are still present");
    const ledger = await prisma.ledgerEntry.findMany({ where: { userId: user.id } });
    assert.ok(ledger.some((row) => row.kind === "REFUND" && row.amountCents === -8_000), "with the refund ledger entry");
    const notes = await prisma.creditNote.findMany({ where: { userId: user.id } });
    const payments = await prisma.payment.findMany({ where: { userId: user.id } });
    const refunds = await prisma.refund.findMany({ where: { userId: user.id } });
    assert.deepEqual([notes.length, payments.length, refunds.length], [1, 1, 1], "the credit note, the payment and the refund stay");
    for (const row of [...invoices, ...notes, ...payments, ...refunds, ...ledger]) {
      assert.equal(row.legalBasis, "tax_law", `kept for tax law: ${row.id}`);
      assert.ok(Math.abs(yearsAhead(row.retainUntil) - 7) < 0.02, `for 7 years: ${row.retainUntil}`);
    }
    const books = await assertBooks(user.id, "after the deletion");
    assert.deepEqual([books.balanceCents, books.heldCents], [0, 0], "the wallet is zero");

    // Abuse and security records stay, flagged for 2 years: the ownership proof and the run's authorization, with where the run came from.
    const proof = await prisma.ownershipProof.findFirstOrThrow({ where: { userId: user.id } });
    assert.equal(proof.legalBasis, "security");
    assert.ok(Math.abs(yearsAhead(proof.retainUntil) - 2) < 0.02);
    const authorization = await prisma.runAuthorization.findUniqueOrThrow({ where: { runId: sealed.run.id } });
    assert.equal(authorization.legalBasis, "security");
    assert.equal(authorization.runRecord?.egressIp, "198.51.100.200", "the source address of the deleted run is kept with its authorization");

    // The old address is told, in the scenario's words.
    const doneMail = await waitForMail({ to: email, subject: "Your account has been deleted", since: doneSince });
    assert.ok(doneMail.text.includes(DELETED_TEXT), `the mail says exactly: ${DELETED_TEXT}`);

    // The audit trail: request, verification, decision and deletion.
    assert.deepEqual(
      (await deletionAudit(user.id)).map((row) => [row.action, row.actor]),
      [
        ["account.delete.request", `customer:${email}`],
        ["account.delete.verify", OPS_ACTOR],
        ["account.delete.decision", OPS_ACTOR],
        ["account.delete.complete", "system"],
      ],
    );
    assert.ok(await prisma.auditLog.findFirst({ where: { action: "account.export", target: `user:${user.id}`, actor: OPS_ACTOR } }), "the export is audited");

    // The address is free again: signing in with it opens a new, empty account.
    const fresh = new Client();
    await fresh.loginAs(email);
    const newAccount = await prisma.user.findUniqueOrThrow({ where: { email } });
    made.users.push(newAccount.id);
    assert.notEqual(newAccount.id, user.id);
  },
);

test("S3a: below $50 the credit is forfeited and the ledger says why; an open abuse case forfeits too unless the owner overrides, a refund above $100 waits for a second admin, and the deletion waits for both", async () => {
  // A staff-logged request for $30 of purchased credit: below $50.
  const { user: small } = await customer("s3a-small", { balanceCents: 3_000 });
  const since = Date.now();
  const log = await staffForm(ops, small.id, "data-log-deletion");
  const logged = await replayForm(ops, log, { reason: "The customer asked by mail from the account address", confirm: true });
  assert.equal(logged.location, `${customerPage(small.id)}?ok=deletion-logged#deletion`);
  const smallDeletion = await latestDeletion(small.id);
  assert.deepEqual([smallDeletion.source, smallDeletion.requestedBy], ["staff", OPS_ACTOR]);
  const told = await waitForMail({ to: small.email, subject: "Your account is scheduled for deletion", since });
  assert.ok(told.text.includes(scheduledSentence(smallDeletion.scheduledFor)));

  await checkAsStaff(small.id, "mail");
  assert.match((await readPage(ops, customerPage(small.id))).text, /The rule: forfeit \$30\.00\. The purchased credit left is below \$50\./);
  const decideSmall = await staffForm(ops, small.id, "data-decide-deletion");
  assert.equal((await replayForm(ops, decideSmall, { confirm: true })).location, `${customerPage(small.id)}?ok=deletion-decided#deletion`);
  await coolingOffPassed(smallDeletion.id);
  await accountsJob();
  assert.equal(await statusOf(small.id), "DELETED");
  const smallBooks = await assertBooks(small.id, "forfeited");
  assert.equal(smallBooks.balanceCents, 0);
  const forfeit = smallBooks.ledger.at(-1);
  assert.equal(forfeit.amountCents, -3_000);
  assert.match(String(forfeit.meta?.reason), /below \$50/, "the ledger records why");

  // $250 of purchased credit with an open abuse case: the rule forfeits it.
  const { user: large } = await customer("s3a-large", { balanceCents: 25_000 });
  const ticket = await prisma.abuseTicket.create({
    data: { reference: unique("AB-S3A").toUpperCase(), receivedAt: new Date(), channel: "email", sender: "soc@reporter.e2e.test", nature: "scan", userId: large.id, createdBy: "admin:fixture" },
  });
  made.tickets.push(ticket.id);
  const client = new Client();
  await client.loginAs(large.email);
  assert.equal((await postForm(client, "/account", "data-delete-account", { confirm: "on" })).location, "/account?ok=delete-requested");
  const largeDeletion = await latestDeletion(large.id);
  await checkAsStaff(large.id, "session");
  assert.match((await readPage(ops, customerPage(large.id))).text, /The rule: forfeit \$250\.00\. An abuse case is open for this account\./);

  // Only the owner overrides the rule: Ops is refused, the Admin role overrides it to a refund.
  const admin = await adminClient(TEST.adminEmail);
  const override = await staffForm(admin, large.id, "data-override-deletion");
  assert.ok(!(await readPage(ops, customerPage(large.id))).html.includes("data-override-deletion"), "Ops is shown no override");
  const refused = await replayForm(ops, override, { decision: "refund", reason: "The abuse case is a false positive", confirm: true });
  assert.match(refused.location || "", /^\/admin\/not-allowed\?action=account\.delete\.override/);
  const overridden = await replayForm(admin, override, { decision: "refund", reason: "The abuse case is a false positive", confirm: true });
  assert.equal(overridden.location, `${customerPage(large.id)}?ok=deletion-approval#deletion`);
  assert.match((await readPage(admin, `${customerPage(large.id)}?ok=deletion-approval`)).text, /Waiting for a second approver\./);
  const approval = await prisma.moneyApproval.findFirstOrThrow({ where: { userId: large.id, status: "pending" } });
  assert.deepEqual([approval.kind, approval.amountCents, approval.requestedBy], ["refund", 25_000, ADMIN_ACTOR]);
  assert.equal((await assertBooks(large.id)).balanceCents, 25_000, "nothing moved yet");

  // The deletion waits for the second admin, and for the abuse case.
  await coolingOffPassed(largeDeletion.id);
  await accountsJob();
  assert.equal(await statusOf(large.id), "DELETE_REQUESTED", "not while a refund waits for a second approver");
  const second = await adminClient(TEST.secondAdminEmail);
  const approved = await postForm(second, `/admin/payments?q=${encodeURIComponent(large.email)}`, `data-approval-approve="${approval.id}"`, {});
  assert.match(approved.location || "", /ok=/);
  const refundRow = await prisma.ledgerEntry.findFirstOrThrow({ where: { userId: large.id, kind: "REFUND" } });
  assert.equal(refundRow.amountCents, -25_000, "the refund moved on the approval");
  await accountsJob();
  assert.equal(await statusOf(large.id), "DELETE_REQUESTED", "not while an abuse case is open: nothing is deleted during an abuse case");
  await prisma.abuseTicket.update({ where: { id: ticket.id }, data: { status: "closed", resolvedAt: new Date() } });
  await accountsJob();
  assert.equal(await statusOf(large.id), "DELETED");
  assert.equal((await assertBooks(large.id, "refunded")).balanceCents, 0);

  const decision = (await deletionAudit(large.id)).find((row) => row.action === "account.delete.decision");
  assert.deepEqual([decision.actor, decision.meta.decision, decision.meta.rule, decision.meta.override], [ADMIN_ACTOR, "refund", "forfeit", true]);
  assert.ok(await prisma.abuseTicket.findUnique({ where: { id: ticket.id } }), "the abuse ticket stays");
});
