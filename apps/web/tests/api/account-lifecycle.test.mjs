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

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { captureForms, opsClient, pickForm, replayForm, supportClient } from "../support/admin.mjs";
import { disconnect, prisma } from "../support/db.mjs";
import { APP_ENV, TEST } from "../support/env.mjs";
import { createCustomer, createSealedReport, createUserKey, unique, uniqueEmail } from "../support/factories.mjs";
import { Client, waitForApp } from "../support/http.mjs";
import { inbox, linkFrom, waitForMail } from "../support/mail.mjs";
import { openSignInLink, requestSignInLink, signInLinkFrom, signInWithMagicLink } from "../support/mail-area.mjs";
import { SKIP_NO_CHECKOUT, fakeSessionFor, fakeStripe, postForm, readPage } from "../support/money.mjs";

const ABUSE = (APP_ENV.ABUSE_EMAIL || "abuse@hackmywebsite.ai").trim();
const OPS_ACTOR = `admin:${TEST.opsEmail}`;
const DUTCH_CONSUMER = { country: "NL", name: "Jan Jansen", line1: "Damrak 1", postalCode: "1012 LG", city: "Amsterdam" };

let ops;
const made = { users: [] };

before(async () => {
  await waitForApp();
  ops = await opsClient();
});

after(async () => {
  for (const userId of made.users) await removeAccount(userId).catch((error) => console.error("cleanup failed", error));
  await disconnect();
});

/** Everything a test account of this file left behind. */
async function removeAccount(userId) {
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
