// S4 in docs/SIMULATION-OPEN-DECISIONS.md: role-mailbox codes and the stranger lockout.
//
// The decisions, as the portal reads them:
//   - A code is eight digits. A six-digit code is refused before it costs a try.
//   - Wrong codes are counted per hostname over a rolling 24 hours, across all codes and all
//     accounts, the owner's included. The tenth pauses mailbox codes for that host for 15 minutes,
//     for everyone, never for a week. While the count stays at ten or more, every further wrong
//     code starts a new 15-minute pause; the third pause within 24 hours lasts 24 hours and opens
//     a staff ticket.
//   - The "owner" is an account whose Domain row for the host has a valid verification. Every other
//     account that holds the host shares one quota: 3 codes per hour and 10 per 24 hours. An owner
//     has its own 5 per hour, which the others cannot use up.
//   - Only an owner (on /domains) or staff (on /admin/verifications, with a reason) switch mailbox
//     codes off. While they are off nobody gets a code for the host. There is no automatic switch-off.
//   - The first pause tells the owners and the abuse desk. Every pause, lift and switch is audited.
//   - DNS, a file and a meta tag keep working throughout.
//   - Unchanged: a code works once, is stored as a keyed hash, is compared in constant time, is bound
//     to the domain row it was mailed for and is replaced by a newer one.
//
// One host is attacked by two strangers and defended by its owner. The tests run in order and share
// `state`. Time is moved by changing the rows that carry it.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST, WEB_ROOT } from "../support/env.mjs";
import { uniqueEmail, uniqueHost } from "../support/factories.mjs";
import { waitForApp } from "../support/http.mjs";
import { inbox, waitForMail } from "../support/mail.mjs";
import { actionFormFields, postActionForm } from "../support/staff-2fa.mjs";
import {
  addDomain,
  adminAction,
  adminClient,
  captureForm,
  checkNow,
  codeFromMail,
  dns,
  domainPage,
  domainUrl,
  enterCode,
  getPage,
  networkReady,
  otherCode,
  outcome,
  pageText,
  publishFile,
  publishMeta,
  publishTxt,
  publishValueFor,
  sendCode,
  signedInCustomer,
  site,
  submitForm,
  verifiedDomainFixture,
} from "../support/verify.mjs";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

const QUOTA_SENTENCE = "Too many codes were requested for this domain. Try again later.";
/** The sentence of the brief. The domains page shows its times with " UTC", so this one does too. */
const pausedSentence = (clock) => `Mailbox codes are paused until ${clock} UTC. Verify with DNS, a file or a meta tag instead.`;

// Known before the tests are declared, because a test decides at declaration whether it is skipped.
await waitForApp();
const network = await networkReady();
const needsNetwork = () => (network.ready ? false : `skipped: ${network.reason}`);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Filled in before(): the host, its owner and two strangers, each { client, email, user, host, domainId }. */
const state = { ticketIds: [] };

before(async () => {
  await waitForApp();
  const host = uniqueHost("rmh");
  const owner = await signedInCustomer(uniqueEmail("rmh-owner"));
  const { domain } = await verifiedDomainFixture(owner.user, host);
  const strangers = [];
  for (let index = 0; index < 2; index++) {
    const stranger = await signedInCustomer(uniqueEmail("rmh-stranger"));
    const added = await addDomain(stranger.client, host);
    assert.equal(added.notice, "added", "any account can add the host");
    strangers.push({ ...stranger, host, domainId: added.domain });
  }
  Object.assign(state, { host, owner: { ...owner, host, domainId: domain.id }, a: strangers[0], b: strangers[1] });
});

after(async () => {
  if (state.host) {
    for (const name of [state.host, `_hackmywebsite.${state.host}`]) await dns.remove(name).catch(() => undefined);
    await site.remove(state.host).catch(() => undefined);
  }
  if (state.ticketIds.length) await prisma.abuseTicket.deleteMany({ where: { id: { in: state.ticketIds } } });
  await disconnect();
});

// ------------------------------------------------------------------ helpers

const hostTarget = (host) => `host:${host}`;
const hostRows = (host, action) => prisma.auditLog.findMany({ where: { target: hostTarget(host), action }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
const codeRows = (domainId) => prisma.domainVerification.findMany({ where: { domainId, method: "email" }, orderBy: { createdAt: "asc" } });
const openCode = (domainId) => prisma.domainVerification.findFirst({ where: { domainId, method: "email", usedAt: null }, orderBy: { createdAt: "desc" } });
// The role mailbox takes two screens: which mailbox gets the code, and the code itself.
const tabOf = (who) => domainUrl(who.domainId, "email");
const mailboxStep = (who) => domainUrl(who.domainId, "email", "mailbox");
const codeStep = (who) => domainUrl(who.domainId, "email", "code");

/** HH:MM of a moment the way the domains page shows it: rounded up to the next whole minute, in UTC. */
function clock(value) {
  return new Date(Math.ceil(new Date(value).getTime() / MINUTE) * MINUTE).toISOString().slice(11, 16);
}

/** Request a code through the page and read it from the mail. */
async function requestCode(who, mailbox) {
  const since = Date.now();
  const sent = await sendCode(who.client, who.domainId, mailbox);
  assert.equal(sent.notice, "sent", `${mailbox}: ${JSON.stringify(sent)}`);
  return codeFromMail(await waitForMail({ to: mailbox, since }));
}

async function emailTab(who, step = "mailbox") {
  const { html } = await domainPage(who.client, who.domainId, "email", step);
  return { html, text: pageText(html) };
}

/** What the page says after an action, for a message key in the address. */
async function flashFor(who, key, kind = "error") {
  return pageText(await (await getPage(who.client, `${tabOf(who)}&${kind}=${key}`)).text());
}

/** The pause's 15 minutes (or 24 hours) are over: its end moves into the past. */
async function endPause(row) {
  await prisma.auditLog.update({ where: { id: row.id }, data: { meta: { ...row.meta, until: new Date(Date.now() - 1000).toISOString() } } });
}

const noForms = (html) => !html.includes('name="email"') && !html.includes('name="code"');

// -------------------------------------------------------------------- tests

test("codes are eight digits: a mailed code verifies, a six-digit code is refused before it costs a try, and a code works once", async () => {
  const customer = await signedInCustomer(uniqueEmail("rmh8"));
  const host = uniqueHost("rmh8");
  const added = await addDomain(customer.client, host);
  assert.equal(added.notice, "added");
  const who = { ...customer, host, domainId: added.domain };

  const tab = await emailTab(who);
  assert.match(tab.text, /We mail an eight-digit code to one role mailbox at /);
  assert.match((await emailTab(who, "code")).html, /placeholder="00000000"/);

  const code = await requestCode(who, `security@${host}`);
  assert.match(code, /^\d{8}$/, "the mail carries eight digits");

  for (const short of [code.slice(0, 6), "123456"]) {
    assert.equal((await enterCode(customer.client, who.domainId, short)).error, "code-format", `a six-digit code is refused: ${short}`);
  }
  assert.match(await flashFor(who, "code-format"), /Enter the eight digits from the mail\./);
  const [row] = await codeRows(who.domainId);
  assert.equal(row.attempts, 0, "a six-digit code costs no try");
  assert.match(row.tokenHash, /^[0-9a-f]{64}$/, "stored as a keyed hash");
  assert.ok(!row.tokenHash.includes(code) && !JSON.stringify(row.evidence).includes(code), "never the code itself");

  const verified = await enterCode(customer.client, who.domainId, `${code.slice(0, 4)} ${code.slice(4)}`);
  assert.equal(verified.notice, "verified", "the eight digits verify the domain, typed with a space in the middle");
  assert.equal((await enterCode(customer.client, who.domainId, code)).error, "no-code", "a code works once");
  assert.equal(await prisma.ownershipProof.count({ where: { domainId: who.domainId } }), 1);

  // A newer code replaces the previous one.
  const first = await requestCode(who, `admin@${host}`);
  const second = await requestCode(who, `hostmaster@${host}`);
  if (first !== second) assert.equal((await enterCode(customer.client, who.domainId, first)).error, "code-wrong", "the first code no longer counts");
  assert.equal((await enterCode(customer.client, who.domainId, second)).notice, "verified");
});

test("strangers share 3 codes per hour and 10 per 24 hours for a host, and cannot use up the owner's own 5 per hour", async () => {
  const { host, owner, a, b } = state;
  const since = Date.now();

  for (const role of ["admin", "hostmaster", "postmaster"]) await requestCode(a, `${role}@${host}`);
  const fourth = await sendCode(a.client, a.domainId, `webmaster@${host}`);
  assert.equal(fourth.error, "host-cap", "the fourth request of the hour is refused");
  assert.ok((await flashFor(a, "host-cap")).includes(QUOTA_SENTENCE));
  assert.equal((await sendCode(b.client, b.domainId, `security@${host}`)).error, "host-cap", "every account that does not own the host shares that quota");

  // The owner is not held up by the strangers, and has five per hour of its own.
  for (const role of ["admin", "administrator", "hostmaster", "postmaster", "webmaster"]) state.ownerCode = await requestCode(owner, `${role}@${host}`);
  const sixth = await sendCode(owner.client, owner.domainId, `security@${host}`);
  assert.equal(sixth.error, "send-cap", "the owner's sixth code of the hour is refused");
  assert.match(await flashFor(owner, "send-cap"), /You requested several codes for this domain in the last hour\./);

  await pause(800);
  assert.equal((await inbox({ to: `webmaster@${host}`, since })).length, 1, "the owner's mail to webmaster@ left, the stranger's did not");
  assert.equal((await inbox({ to: `security@${host}`, since })).length, 0, "neither refused request was mailed");

  // An hour later the strangers may ask again, up to ten per 24 hours. The owner's five do not count.
  await prisma.domainVerification.updateMany({ where: { domainId: a.domainId }, data: { createdAt: new Date(Date.now() - 2 * HOUR) } });
  const earlier = new Date(Date.now() - 3 * HOUR);
  for (let index = 0; index < 6; index++) {
    await prisma.domainVerification.create({ data: { domainId: a.domainId, method: "email", tokenHash: "f".repeat(64), expiresAt: earlier, usedAt: earlier, createdAt: earlier } });
  }
  await requestCode(b, `security@${host}`);
  const eleventh = await sendCode(b.client, b.domainId, `abuse@${host}`);
  assert.equal(eleventh.error, "host-cap", "the eleventh request of the strangers in 24 hours is refused");

  // A day later. Every request of this test is now older than 24 hours.
  const rows = await prisma.domain.findMany({ where: { hostname: host }, select: { id: true } });
  await prisma.domainVerification.updateMany({ where: { domainId: { in: rows.map((row) => row.id) } }, data: { createdAt: new Date(Date.now() - 25 * HOUR) } });
});

test("ten wrong codes across codes and accounts pause mailbox codes for 15 minutes, not 7 days, for everyone", async () => {
  const { host, owner, a, b } = state;
  const started = new Date();
  const codeA = await requestCode(a, `security@${host}`);
  const codeB = await requestCode(b, `admin@${host}`);

  // A code belongs to the domain row it was mailed for: A's code is a wrong code on B's row.
  const foreign = codeA !== codeB ? codeA : otherCode(codeB, 9);
  assert.equal((await enterCode(b.client, b.domainId, foreign)).error, "code-wrong");
  for (let attempt = 1; attempt <= 4; attempt++) assert.equal((await enterCode(a.client, a.domainId, otherCode(codeA, attempt))).error, "code-wrong", `A, wrong try ${attempt}`);
  assert.equal((await enterCode(a.client, a.domainId, otherCode(codeA, 5))).error, "code-locked", "the fifth wrong try locks A's code");
  for (let attempt = 1; attempt <= 3; attempt++) assert.equal((await enterCode(b.client, b.domainId, otherCode(codeB, attempt))).error, "code-wrong", `B, wrong try ${attempt}`);
  assert.equal((await hostRows(host, "domain.mailbox.pause")).length, 0, "nine wrong codes: no pause yet");

  // Tabs that stay open meanwhile.
  const staleSendA = await captureForm(a.client, mailboxStep(a), 'name="email"');
  const staleSendOwner = await captureForm(owner.client, mailboxStep(owner), 'name="email"');
  const staleCodeOwner = await captureForm(owner.client, codeStep(owner), 'name="code"');

  const tenth = await enterCode(b.client, b.domainId, otherCode(codeB, 4));
  assert.equal(tenth.error, "code-wrong-paused", "the tenth wrong code pauses mailbox codes");
  assert.match(await flashFor(b, "code-wrong-paused"), /That code is not correct\. Too many wrong codes were entered for this domain, so mailbox codes are paused\./);

  const pauses = await hostRows(host, "domain.mailbox.pause");
  assert.equal(pauses.length, 1, "one pause, written once");
  const [row] = pauses;
  assert.equal(row.actor, "system");
  assert.equal(row.userId, b.user.id, "with the account that entered the tenth wrong code");
  assert.equal(row.ip, b.client.ip, "and its address");
  assert.deepEqual(
    { hostname: row.meta.hostname, wrongTries: row.meta.wrongTries, pause: row.meta.pause, long: row.meta.long, minutes: row.meta.minutes, ticket: row.meta.ticket },
    { hostname: host, wrongTries: 10, pause: 1, long: false, minutes: 15, ticket: null },
  );
  const minutes = (Date.parse(row.meta.until) - row.createdAt.getTime()) / MINUTE;
  assert.ok(minutes > 14.9 && minutes < 15.1, `paused for 15 minutes (got ${minutes})`);
  assert.ok(Date.parse(row.meta.until) - Date.now() < 16 * MINUTE, "nowhere near seven days");
  assert.equal(await prisma.auditLog.count({ where: { action: "domain.mailbox.lockout", createdAt: { gte: started } } }), 0, "there is no seven-day switch-off any more");
  const wrong = await hostRows(host, "domain.code.wrong");
  assert.equal(wrong.length, 10, "every wrong code is on record");
  assert.deepEqual([...new Set(wrong.map((entry) => entry.userId))].sort(), [a.user.id, b.user.id].sort(), "with the account that entered it");
  state.pauseClock = clock(row.meta.until);

  // The page says so, to the owner and to the strangers, and offers no form that cannot work.
  for (const who of [owner, a, b]) {
    const tab = await emailTab(who);
    assert.ok(noForms((await emailTab(who, "code")).html), "nor does the screen of the code");
    assert.match(tab.html, /data-mailbox-off="paused"/);
    assert.ok(tab.text.includes(pausedSentence(state.pauseClock)), `the paused sentence is on the page: ${tab.text.slice(tab.text.indexOf("Mailbox codes"), tab.text.indexOf("Mailbox codes") + 160)}`);
    assert.ok(noForms(tab.html), "no form invites a request or a code");
  }

  // Paused for everyone: no code for a stranger nor for the owner, and the owner's open code is not checked.
  const sincePause = Date.now();
  assert.equal((await staleSendA({ email: `webmaster@${host}` })).error, "mailbox-paused");
  assert.equal((await staleSendOwner({ email: `abuse@${host}` })).error, "mailbox-paused", "the owner is paused too");
  assert.match(await flashFor(a, "mailbox-paused"), /No code was sent: mailbox codes for this domain are paused\./);
  assert.equal((await staleCodeOwner({ code: state.ownerCode })).error, "code-paused", "even the right code is not checked during the pause");
  assert.match(await flashFor(owner, "code-paused"), /That code was not checked: mailbox codes for this domain are paused\./);
  const ownerOpen = await openCode(owner.domainId);
  assert.ok(ownerOpen, "the owner's code is still open");
  assert.equal(ownerOpen.attempts, 0, "and nothing was spent on it");
  assert.equal(await prisma.ownershipProof.count({ where: { domainId: owner.domainId } }), 1, "no new proof: only the one the owner already had");
  await pause(800);
  for (const role of ["webmaster", "abuse"]) assert.equal((await inbox({ to: `${role}@${host}`, since: sincePause })).length, 0, `nothing was mailed to ${role}@`);
});

test("the first pause tells the owner and the abuse desk, and opens no ticket", async () => {
  const { host, owner, a, b } = state;
  const [row] = await hostRows(host, "domain.mailbox.pause");

  const notes = await prisma.notification.findMany({ where: { userId: owner.user.id, kind: "mailbox_paused" } });
  assert.equal(notes.length, 1, "one notification for the owner");
  const [note] = notes;
  assert.equal(note.title, `Mailbox codes for ${host} are paused`);
  assert.ok(note.body.includes(`until ${state.pauseClock} UTC`), note.body);
  assert.equal(note.href, tabOf(owner));
  const mail = await waitForMail({ to: owner.email, subject: `Mailbox codes for ${host} are paused` });
  assert.ok(mail.text.includes(`until ${state.pauseClock} UTC`));
  assert.equal(await prisma.notification.count({ where: { userId: { in: [a.user.id, b.user.id] }, kind: "mailbox_paused" } }), 0, "the strangers are not told");

  // The abuse desk gets its alert mail, once for this pause. It names no domain and no customer and links the staff record.
  const desk = await prisma.emailOutbox.findMany({ where: { dedupeKey: `mailbox-pause:${row.id}` } });
  assert.equal(desk.length, 1);
  assert.equal(desk[0].kind, "abuse_alert");
  const deskMail = await waitForMail({ to: desk[0].toAddress, subject: "Mailbox codes paused for a domain", since: row.createdAt.getTime() - 5000 });
  assert.ok(!deskMail.text.includes(host) && !deskMail.text.includes(owner.email), "no domain and no customer in the desk's mailbox");
  assert.match(deskMail.text, /\/admin\/verifications\?domain=/);

  assert.equal(await prisma.abuseTicket.count({ where: { target: host } }), 0, "a first pause opens no ticket");
});

test("while mailbox codes are paused, a DNS record, a file and a meta tag still verify the domain", { skip: needsNetwork() }, async () => {
  const { host, owner } = state;
  const value = publishValueFor(await prisma.domain.findUniqueOrThrow({ where: { id: owner.domainId } }));

  await publishTxt(host, value);
  assert.equal((await checkNow(owner.client, owner.domainId, "dns")).notice, "verified", "DNS record");
  await publishFile(host, value);
  assert.equal((await checkNow(owner.client, owner.domainId, "file")).notice, "verified", "file on the site");
  await publishMeta(host, value);
  assert.equal((await checkNow(owner.client, owner.domainId, "meta")).notice, "verified", "meta tag");

  const proofs = await prisma.ownershipProof.findMany({ where: { domainId: owner.domainId, method: { in: ["dns", "file", "meta"] } }, select: { method: true } });
  assert.deepEqual(proofs.map((proof) => proof.method).sort(), ["dns", "file", "meta"]);
  const tab = await emailTab(owner);
  assert.match(tab.html, /data-mailbox-off="paused"/, "and mailbox codes are still paused");
});

test("after the 15 minutes the role mailbox is offered again and a new code works", async () => {
  const { host, owner } = state;
  const [row] = await hostRows(host, "domain.mailbox.pause");
  await endPause(row);

  const tab = await emailTab(owner);
  assert.ok(!/data-mailbox-off/.test(tab.html), "no longer paused");
  assert.ok(tab.html.includes('name="email"') && (await emailTab(owner, "code")).html.includes('name="code"'), "both forms are back");

  const code = await requestCode(owner, `security@${host}`);
  assert.equal((await enterCode(owner.client, owner.domainId, code)).notice, "verified");
  const proof = await prisma.ownershipProof.findFirstOrThrow({ where: { domainId: owner.domainId }, orderBy: { verifiedAt: "desc" } });
  assert.equal(proof.method, "email");
  assert.equal(proof.evidence.mailbox, `security@${host}`);
  const verify = await prisma.auditLog.findFirstOrThrow({ where: { target: `domain:${owner.domainId}`, action: "domain.verify" }, orderBy: { createdAt: "desc" } });
  assert.equal(verify.meta.method, "email", "the audit row shows the role mailbox");
});

test("while ten wrong codes stand in the 24 hours each further wrong code pauses again, and the third pause lasts 24 hours and opens a staff ticket", async () => {
  const { host, owner, a } = state;
  const code = await requestCode(a, `postmaster@${host}`);

  assert.equal((await enterCode(a.client, a.domainId, otherCode(code, 1))).error, "code-wrong-paused", "the eleventh wrong code pauses again");
  let pauses = await hostRows(host, "domain.mailbox.pause");
  assert.equal(pauses.length, 2);
  assert.deepEqual({ pause: pauses[1].meta.pause, long: pauses[1].meta.long, minutes: pauses[1].meta.minutes, wrongTries: pauses[1].meta.wrongTries }, { pause: 2, long: false, minutes: 15, wrongTries: 11 });
  assert.equal(await prisma.notification.count({ where: { userId: owner.user.id, kind: "mailbox_paused" } }), 1, "only the first pause is announced");
  assert.equal(await prisma.emailOutbox.count({ where: { dedupeKey: `mailbox-pause:${pauses[1].id}` } }), 0);

  await endPause(pauses[1]);
  assert.equal((await enterCode(a.client, a.domainId, otherCode(code, 2))).error, "code-wrong-paused", "and so does the twelfth");
  pauses = await hostRows(host, "domain.mailbox.pause");
  assert.equal(pauses.length, 3);
  const long = pauses[2];
  assert.deepEqual({ pause: long.meta.pause, long: long.meta.long, minutes: long.meta.minutes, wrongTries: long.meta.wrongTries }, { pause: 3, long: true, minutes: 24 * 60, wrongTries: 12 });
  const hours = (Date.parse(long.meta.until) - long.createdAt.getTime()) / HOUR;
  assert.ok(hours > 23.9 && hours < 24.1, `the third pause lasts 24 hours (got ${hours})`);

  const ticket = await prisma.abuseTicket.findFirst({ where: { target: host } });
  assert.ok(ticket, "a staff ticket exists");
  state.ticketIds.push(ticket.id);
  assert.equal(ticket.reference, long.meta.ticket, "the pause names its ticket");
  assert.deepEqual({ status: ticket.status, channel: ticket.channel, nature: ticket.nature, createdBy: ticket.createdBy }, { status: "open", channel: "other", nature: "other", createdBy: "system" });
  assert.ok(Math.abs(ticket.deadlineAt.getTime() - Date.parse(long.meta.until)) < 5000, "due when the long pause ends");
  const timeline = await prisma.auditLog.findMany({ where: { target: `abuse:${ticket.reference}` }, select: { action: true } });
  assert.deepEqual(timeline.map((entry) => entry.action).sort(), ["abuse.ticket.alert.created", "abuse.ticket.create"], "logged, and the desk alerted with its ticket mail");

  const tab = await emailTab(owner);
  assert.ok(tab.text.includes(pausedSentence(clock(long.meta.until))), "the page gives the end of the long pause");
});

test("only a verified owner or staff can switch mailbox codes off, a stranger cannot, and while they are off nobody gets a code", async () => {
  const { host, owner, a } = state;
  const admin = await adminClient();
  const record = `/admin/verifications?domain=${owner.domainId}`;

  // Staff lift the 24-hour pause after a look at the ticket. A lift needs a reason and is audited.
  const liftForm = (form) => form.includes("Lift the pause");
  assert.equal((await adminAction(admin, record, liftForm, { mailboxReason: "  " })).error, "reason");
  const reasonLift = "Checked the ticket with the owner by phone.";
  assert.equal((await adminAction(admin, record, liftForm, { mailboxReason: reasonLift })).done, "mailbox-lifted");
  const [lift] = await hostRows(host, "domain.mailbox.unpause");
  assert.equal(lift.actor, `admin:${TEST.adminEmail}`);
  assert.equal(lift.meta.reason, reasonLift);
  assert.ok(!/data-mailbox-off/.test((await emailTab(owner)).html), "the pause is over");

  // The owner is offered the switch, a stranger is not.
  const ownerHtml = (await emailTab(owner)).html;
  const switchOff = actionFormFields(ownerHtml, 'name="switch" value="off"');
  assert.ok(switchOff, "the owner sees the switch");
  assert.equal(actionFormFields((await emailTab(a)).html, 'name="switch"'), null, "a stranger does not");

  // A stranger who posts the owner's switch, with its own domain row or with the owner's, changes nothing.
  const forged = async (domainId) => {
    const response = await postActionForm(a.client, tabOf(a), switchOff, { domainId });
    await response.arrayBuffer().catch(() => undefined);
    return outcome({ status: response.status, location: response.headers.get("location") });
  };
  assert.equal((await forged(a.domainId)).error, "mailbox-owner");
  assert.equal((await forged(owner.domainId)).error, "domain");
  assert.match(await flashFor(a, "mailbox-owner"), /Only a verified owner of this domain, or our staff, can switch mailbox codes off or on\./);
  assert.equal((await hostRows(host, "domain.mailbox.off")).length, 0, "nothing was switched");

  // The owner switches mailbox codes off: nobody gets a code, in any account.
  const staleSendA = await captureForm(a.client, mailboxStep(a), 'name="email"');
  const off = outcome(await submitForm(owner.client, tabOf(owner), 'name="switch" value="off"'));
  assert.equal(off.notice, "switched-off");
  const [ownerOff] = await hostRows(host, "domain.mailbox.off");
  assert.equal(ownerOff.actor, `customer:${owner.email}`);
  assert.equal(ownerOff.meta.by, "owner");
  const ownerTab = await emailTab(owner);
  assert.match(ownerTab.html, /data-mailbox-off="switched-off"/);
  assert.ok(ownerTab.html.includes('name="switch" value="on"'), "the owner can switch them on again");
  const switchOn = actionFormFields(ownerTab.html, 'name="switch" value="on"');
  const strangerTab = await emailTab(a);
  assert.match(strangerTab.html, /data-mailbox-off="switched-off"/);
  assert.ok(strangerTab.text.includes(`Mailbox codes are switched off for ${host}.`));
  assert.ok(noForms(strangerTab.html) && noForms((await emailTab(a, "code")).html), "no form invites a request or a code");
  const since = Date.now();
  assert.equal((await staleSendA({ email: `webmaster@${host}` })).error, "mailbox-off");
  assert.match(await flashFor(a, "mailbox-off"), /No code was sent: mailbox codes are switched off for this domain\./);
  await pause(800);
  assert.equal((await inbox({ to: `webmaster@${host}`, since })).length, 0, "nothing was mailed");

  const on = outcome(await submitForm(owner.client, tabOf(owner), 'name="switch" value="on"'));
  assert.equal(on.notice, "switched-on");
  const [ownerOn] = await hostRows(host, "domain.mailbox.on");
  assert.equal(ownerOn.actor, `customer:${owner.email}`);

  // Staff switch them off with a reason. The owner cannot switch that on; staff can.
  const offForm = (form) => form.includes("Switch mailbox codes off");
  assert.equal((await adminAction(admin, record, offForm, { mailboxReason: "" })).error, "reason");
  const reasonOff = "Abuse ticket: codes guessed from several accounts.";
  assert.equal((await adminAction(admin, record, offForm, { mailboxReason: reasonOff })).done, "mailbox-off");
  const staffOff = (await hostRows(host, "domain.mailbox.off"))[1];
  assert.equal(staffOff.actor, `admin:${TEST.adminEmail}`);
  assert.deepEqual({ by: staffOff.meta.by, reason: staffOff.meta.reason }, { by: "staff", reason: reasonOff });
  const heldOff = await emailTab(owner);
  assert.ok(heldOff.text.includes(`Our staff switched mailbox codes off for ${host}.`));
  assert.ok(!heldOff.html.includes('name="switch"'), "no switch for the owner while staff hold it off");
  const ownerTry = await postActionForm(owner.client, tabOf(owner), switchOn, { domainId: owner.domainId });
  await ownerTry.arrayBuffer().catch(() => undefined);
  assert.equal(outcome({ status: ownerTry.status, location: ownerTry.headers.get("location") }).error, "mailbox-staff-off");
  const overview = await (await getPage(admin, "/admin/verifications")).text();
  const listed = overview.match(new RegExp(`<tr[^>]*data-mailbox-guard="${escape(host)}"[\\s\\S]*?</tr>`))?.[0];
  assert.ok(listed && /Switched off by staff/.test(pageText(listed)), "staff see the host in the list");

  assert.equal((await adminAction(admin, record, (form) => form.includes("Switch mailbox codes on"), { mailboxReason: "Owner asked for codes back." })).done, "mailbox-on");
  const staffOn = (await hostRows(host, "domain.mailbox.on"))[1];
  assert.equal(staffOn.actor, `admin:${TEST.adminEmail}`);
  const back = await emailTab(owner);
  assert.ok(!/data-mailbox-off/.test(back.html) && back.html.includes('name="email"'), "mailbox codes are on again");
});

test("codes stay single-use, hashed at rest, bound to their domain row and compared in constant time", () => {
  // Single use, the keyed hash at rest, the binding to the domain row and the newer code that replaces
  // the older one are shown above through the pages. The comparison itself is read from the source:
  // a timing difference is not something a test over HTTP can measure reliably.
  const core = fs.readFileSync(path.join(WEB_ROOT, "src", "lib", "verification-core.ts"), "utf8");
  const service = fs.readFileSync(path.join(WEB_ROOT, "src", "lib", "verification.ts"), "utf8");
  const safeEqual = core.match(/export function safeEqual\([\s\S]*?\n}/)?.[0] ?? "";
  assert.match(safeEqual, /timingSafeEqual\(/, "safeEqual compares with crypto.timingSafeEqual");
  assert.match(core, /createHmac\("sha256", pepper\)\.update\(`domain-code:\$\{salt\}:\$\{code\}`\)/, "a keyed hash, salted with the domain row");
  assert.match(service, /safeEqual\(row\.tokenHash, hashCode\(code, domain\.id, codePepper\(\)\)\)/, "a typed code is compared with the stored hash of its own domain row");
  assert.match(service, /method: "email", usedAt: null/, "only an open role-mailbox code is looked at");
});
