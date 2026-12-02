// The abuse desk (contract D27, docs/ABUSE-RESPONSE.md): a notice becomes a ticket with a
// deadline, a source IP plus a time leads to the run, the run's authorization record is
// frozen on the ticket and can be printed and exported, and the log goes to the provider
// as CSV or JSON. Every step is taken through HTTP as a signed-in admin.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { unique } from "../support/factories.mjs";
import { waitForApp } from "../support/http.mjs";
import { FIXTURE_STATEMENT, adminClient, captureForms, createAuthorizedRun, createFixturePool, getPage, pickForm, replayForm, submitForm } from "../support/admin.mjs";

const ADMIN_ACTOR = `admin:${TEST.adminEmail}`;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const STATEMENT = FIXTURE_STATEMENT;

let admin;
let pool;
const tag = unique("abuse");
const cleanup = [];
const customerIds = [];
const ticketIds = [];

before(async () => {
  await waitForApp();
  admin = await adminClient();
  pool = await createFixturePool({ prefix: 29, status: "OFFLINE" });
});

after(async () => {
  for (const task of cleanup.reverse()) await task().catch((error) => console.error("cleanup failed", error));
  const tickets = await prisma.abuseTicket.findMany({ where: { OR: [{ id: { in: ticketIds } }, { sender: { contains: tag } }] }, select: { id: true, reference: true } });
  await prisma.auditLog.deleteMany({ where: { target: { in: tickets.map((ticket) => `abuse:${ticket.reference}`) } } });
  await prisma.abuseTicket.deleteMany({ where: { id: { in: tickets.map((ticket) => ticket.id) } } });
  await prisma.egressIpState.deleteMany({ where: { poolId: pool.id } });
  await prisma.egressPool.deleteMany({ where: { id: pool.id } });
  await prisma.run.deleteMany({ where: { userId: { in: customerIds } } });
  await prisma.runAuthorization.deleteMany({ where: { userId: { in: customerIds } } });
  await prisma.ownershipProof.deleteMany({ where: { userId: { in: customerIds } } });
  await prisma.user.deleteMany({ where: { id: { in: customerIds } } });
  await disconnect();
});

/** The n-th address of the fixture pool (a documentation range). */
const address = (n) => pool.cidr.split("/")[0].replace(/\d+$/, (last) => String(Number(last) + n));
const utcField = (date) => date.toISOString().slice(0, 16);
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

async function page(path) {
  const { status, html } = await getPage(admin, path);
  // React separates adjacent text nodes with empty comments. Strip them so text can be matched as a reader sees it.
  return { status, html: html.replaceAll("<!-- -->", "") };
}

/** A finished run of a fresh customer, with the source address it used and, by default, its authorization. */
async function arrangeRun({ ip, from, to, authorize = true }) {
  const arranged = await createAuthorizedRun({ pool, ip, from, to, authorize, findingTitle: `Secret finding ${tag}` });
  customerIds.push(arranged.customer.user.id);
  return arranged;
}

async function arrangeTicket(data = {}) {
  const ticket = await prisma.abuseTicket.create({
    data: {
      reference: `AB-T-${unique("t")}`.toUpperCase(),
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

const candidates = (html) => [...html.matchAll(/data-candidate="([^"]+)"/g)].map((match) => match[1]);
/** One step of the ticket page by its id. */
const section = (html, id) => html.match(new RegExp(`<section id="${id}"[\\s\\S]*?</section>`))?.[0] || "";
const timeline = (reference) => prisma.auditLog.findMany({ where: { target: `abuse:${reference}` }, orderBy: { createdAt: "asc" } });

// ---------------------------------------------------------------------------

test("logging a notice opens a ticket with a reference, a deadline and an audit row", async () => {
  const received = new Date(Date.now() - 20 * MINUTE);
  const sender = `abusedesk-${tag}@provider.e2e.test`;
  const raw = `Dear customer,\nwe received a complaint about ${address(1)}.\nNotice ${tag}`;
  const result = await submitForm(admin, "/admin/abuse/new", 'name="sender"', {
    sender,
    providerNoticeId: `LSW-${tag}`,
    channel: "email",
    nature: "scan",
    receivedAt: utcField(received),
    deadlineAt: "",
    sourceIp: address(1),
    target: "https://Shop.Example-Target.e2e.test/login?x=1",
    occurredAt: utcField(new Date(received.getTime() - 30 * MINUTE)),
    rawMessage: raw,
  });
  assert.equal(result.status, 303);
  const id = result.location.match(/\/admin\/abuse\/([^?]+)\?ok=created/)?.[1];
  assert.ok(id, `redirects to the ticket (${result.location})`);
  ticketIds.push(id);

  const ticket = await prisma.abuseTicket.findUniqueOrThrow({ where: { id } });
  assert.match(ticket.reference, /^AB-\d{8}-[2-9A-HJ-NP-Z]{4}$/, "a reference staff can read out loud");
  assert.equal(ticket.status, "open");
  assert.equal(ticket.sender, sender);
  assert.equal(ticket.senderDomain, "provider.e2e.test");
  assert.equal(ticket.sourceIp, address(1));
  assert.equal(ticket.target, "shop.example-target.e2e.test", "the target is kept as a bare host");
  assert.equal(ticket.rawMessage, raw);
  assert.equal(ticket.createdBy, ADMIN_ACTOR);
  // No deadline in the notice: 24 hours from receipt, and the ticket says it was assumed.
  assert.equal(Math.round((ticket.deadlineAt.getTime() - ticket.receivedAt.getTime()) / HOUR), 24);
  assert.match(ticket.notes || "", /Deadline assumed/);

  // The ticket is created, and the desk is alerted by mail about the new ticket (S32).
  const rows = await timeline(ticket.reference);
  assert.deepEqual(rows.map((row) => row.action).sort(), ["abuse.ticket.alert.created", "abuse.ticket.create"]);
  rows.sort((a, b) => (a.action === "abuse.ticket.create" ? -1 : b.action === "abuse.ticket.create" ? 1 : 0));
  assert.equal(rows[0].action, "abuse.ticket.create");
  assert.equal(rows[0].actor, ADMIN_ACTOR);
  assert.equal(rows[0].meta.deadlineAssumed, true);

  const detail = await page(`/admin/abuse/${id}`);
  assert.equal(detail.status, 200);
  assert.ok(detail.html.includes(ticket.reference));
  assert.match(detail.html, /Answer due in 23 h/, "the deadline clock");
  assert.match(detail.html, /Not acknowledged yet/);

  const invalid = await submitForm(admin, "/admin/abuse/new", 'name="sender"', { sender: `x-${tag}@e2e.test`, sourceIp: "not-an-ip" });
  assert.match(invalid.location || "", /error=ip/, "an invalid source IP is refused");
  const noSender = await submitForm(admin, "/admin/abuse/new", 'name="sender"', { sender: "" });
  assert.match(noSender.location || "", /error=required/);
});

test("the desk lists open tickets by deadline and marks the overdue ones", async () => {
  const sender = `order-${tag}@reporter.e2e.test`;
  const late = await arrangeTicket({ sender, deadlineAt: new Date(Date.now() - 3 * HOUR) });
  const soon = await arrangeTicket({ sender, deadlineAt: new Date(Date.now() + 2 * HOUR) });
  const later = await arrangeTicket({ sender, deadlineAt: new Date(Date.now() + 30 * HOUR) });
  const done = await arrangeTicket({ sender, status: "closed", resolution: "false-positive", resolvedAt: new Date(), closedBy: "x", deadlineAt: new Date(Date.now() - 50 * HOUR) });

  const open = await page(`/admin/abuse?q=${encodeURIComponent(sender)}`);
  const order = [...open.html.matchAll(/data-ticket="([^"]+)" data-overdue="(true|false)"/g)].map((match) => [match[1], match[2]]);
  assert.deepEqual(order, [[late.reference, "true"], [soon.reference, "false"], [later.reference, "false"]], "earliest deadline first, the closed ticket is not in the open view");
  assert.match(open.html, /Overdue by 3 h/);
  assert.match(open.html, /Due in 1 h 5\d min|Due in 2 h 0 min/);

  const closed = await page(`/admin/abuse?status=closed&q=${encodeURIComponent(sender)}`);
  assert.ok(closed.html.includes(done.reference));
  assert.ok(!closed.html.includes(late.reference));
  assert.ok(!/data-overdue="true"/.test(closed.html), "a closed ticket is never overdue");

  const byIp = await page(`/admin/abuse?status=all&q=${encodeURIComponent(late.reference.toLowerCase())}`);
  assert.ok(byIp.html.includes(late.reference), "search by reference, any case");
});

test("a source IP plus a UTC time finds the run that used it, and only that run", async () => {
  const day = new Date(Date.now() - 26 * HOUR);
  day.setUTCMinutes(0, 0, 0);
  const at = (hours, minutes = 0) => new Date(day.getTime() + hours * HOUR + minutes * MINUTE);
  const ipX = address(1);
  const ipY = address(2);
  const morning = await arrangeRun({ ip: ipX, from: at(0), to: at(1) });
  const afternoon = await arrangeRun({ ip: ipX, from: at(3), to: at(4) });
  const other = await arrangeRun({ ip: ipY, from: at(0), to: at(1) });
  const ticket = await arrangeTicket({ sourceIp: ipX, occurredAt: at(0, 30) });
  const url = (params) => `/admin/abuse/${ticket.id}?${new URLSearchParams({ find: "1", ...params })}`;

  // The ticket's own facts are searched right away.
  const first = await page(`/admin/abuse/${ticket.id}`);
  assert.deepEqual(candidates(first.html), [morning.run.id], "same address, active at that time");
  assert.match(first.html, /was assigned to this run from/, "the reason names the egress assignment");
  assert.ok(!first.html.includes(`Secret finding ${tag}`), "a candidate shows facts, never findings");

  assert.deepEqual(candidates((await page(url({ ip: ipX, at: utcField(at(3, 30)) }))).html), [afternoon.run.id], "another time, another run");
  assert.deepEqual(candidates((await page(url({ ip: ipY, at: utcField(at(0, 30)) }))).html), [other.run.id], "another address, another run");

  const between = await page(url({ ip: ipX, at: utcField(at(2)), tol: "15" }));
  assert.deepEqual(candidates(between.html), [], "nothing was running on that address at 02:00");
  assert.match(between.html, /No run of ours matches/);
  const wide = await page(url({ ip: ipX, at: utcField(at(2)), tol: "240" }));
  assert.deepEqual(candidates(wide.html).sort(), [morning.run.id, afternoon.run.id].sort(), "a four-hour clock margin reaches both");

  assert.deepEqual(candidates((await page(url({ host: other.host }))).html), [other.run.id], "by target host");
  assert.deepEqual(candidates((await page(url({ host: `www.${other.host}`, at: utcField(at(0, 10)) }))).html), [other.run.id], "www and the time window");
  assert.deepEqual(candidates((await page(url({ run: afternoon.run.id }))).html), [afternoon.run.id], "by run id");
  assert.deepEqual(candidates((await page(url({ ip: "198.18.0.1", at: utcField(at(0, 30)) }))).html), [], "an address we never used");
});

test("linking a run freezes its authorization record, and later changes do not touch it", async () => {
  const from = new Date(Date.now() - 5 * HOUR);
  const { customer, run, proof, authorization, host } = await arrangeRun({ ip: address(3), from, to: new Date(from.getTime() + HOUR) });
  const ticket = await arrangeTicket({ sourceIp: address(3), occurredAt: new Date(from.getTime() + 20 * MINUTE), providerNoticeId: `N-${tag}` });

  const form = pickForm(await captureForms(admin, `/admin/abuse/${ticket.id}`), (item) => item.fields.some(([name, value]) => name === "runId" && value === run.id));
  const linked = await replayForm(admin, form);
  assert.match(linked.location || "", /ok=linked&step=record#record$/, "the answer lands on the record, and says where it belongs");

  const frozen = await prisma.abuseTicket.findUniqueOrThrow({ where: { id: ticket.id } });
  assert.equal(frozen.runId, run.id);
  assert.equal(frozen.userId, customer.user.id);
  assert.equal(frozen.authorizationType, proof.method);
  assert.equal(frozen.authorizationAt.getTime(), proof.verifiedAt.getTime());
  assert.equal(frozen.target, host, "the target is filled in from the run");
  const record = frozen.authorization;
  assert.equal(record.complete, true);
  assert.deepEqual(record.gaps, []);
  assert.equal(record.run.id, run.id);
  assert.equal(record.account.email, customer.user.email);
  assert.equal(record.authorization.id, authorization.id);
  assert.equal(record.authorization.statement, STATEMENT);
  assert.equal(record.authorization.statementHash, sha256(STATEMENT));
  assert.equal(record.ownership.id, proof.id);
  assert.equal(record.ownership.evidenceHash, proof.evidenceHash);
  assert.ok(!JSON.stringify(record).includes(`Secret finding ${tag}`), "the record holds no findings");
  const linkRow = (await timeline(ticket.reference)).find((row) => row.action === "abuse.ticket.link_run");
  assert.equal(linkRow.meta.runId, run.id);
  assert.equal(linkRow.meta.recordComplete, true);

  // The customer verifies the domain again with another method, the old proof is revoked,
  // and the run row changes. The ticket's record must stay exactly as it was.
  await prisma.domain.update({ where: { id: customer.domain.id }, data: { method: "dns", verifiedMethod: "dns", verifiedAt: new Date(), evidence: { changed: true } } });
  await prisma.ownershipProof.update({ where: { id: proof.id }, data: { revokedAt: new Date(), revokedBy: "admin:test", revokedReason: "superseded" } });
  await prisma.ownershipProof.create({
    data: { domainId: customer.domain.id, userId: customer.user.id, accountEmail: customer.user.email, hostname: host, method: "dns", evidence: { record: "new" }, evidenceHash: sha256("new"), verifiedAt: new Date(), validUntil: new Date(Date.now() + 90 * 24 * HOUR) },
  });
  await prisma.run.update({ where: { id: run.id }, data: { egressIp: "198.18.0.9" } });

  const after = await prisma.abuseTicket.findUniqueOrThrow({ where: { id: ticket.id } });
  assert.deepEqual(after.authorization, record, "the stored record is byte for byte the same");

  const detail = await page(`/admin/abuse/${ticket.id}`);
  assert.match(detail.html, /data-record-complete="true"/);
  assert.match(detail.html, /Code sent to a mailbox at the domain/, "still the method that was valid for this run");
  assert.ok(detail.html.includes(STATEMENT), "what the customer agreed to");
  assert.ok(!detail.html.includes(`Secret finding ${tag}`), "no findings on the ticket");

  // The reply drafts are filled from the ticket and the frozen record.
  assert.match(detail.html, /data-draft="acknowledgement"/);
  assert.match(detail.html, /data-draft="authorized"/);
  assert.match(detail.html, /data-draft="counter-notice"/);
  assert.ok(detail.html.includes(`Re: abuse notice N-${tag} - acknowledgement`));
  assert.ok(detail.html.includes(`run id ${run.id}`));
  assert.ok(detail.html.includes("user agent [user agent]."), "this worker reported no user agent, so staff fill it in");
  assert.ok(detail.html.includes(`authorized security assessment for the owner of ${host}`));
  assert.ok(detail.html.includes("- Authorization: Code sent to a mailbox at the domain from the target owner"));

  // The printable record, and the version without the customer's details.
  const printable = await page(`/admin/abuse/${ticket.id}/record`);
  assert.equal(printable.status, 200);
  assert.match(printable.html, /data-record="complete"/);
  for (const expected of [ticket.reference, run.id, host, STATEMENT, sha256(STATEMENT), proof.evidenceHash, customer.user.email, "100.64.9.9", "fixture-browser/1.0"]) {
    assert.ok(printable.html.includes(expected), `the record shows ${expected}`);
  }
  const redacted = await page(`/admin/abuse/${ticket.id}/record?redact=1`);
  for (const hidden of [customer.user.email, "100.64.9.9", "fixture-browser/1.0", `security@${host}`]) {
    assert.ok(!redacted.html.includes(hidden), `the redacted record leaves out ${hidden}`);
  }
  for (const kept of [run.id, host, STATEMENT, proof.evidenceHash]) assert.ok(redacted.html.includes(kept), `and keeps ${kept}`);
  assert.ok((await timeline(ticket.reference)).some((row) => row.action === "abuse.ticket.view_record"), "opening the record is on the timeline");

  // One ticket as JSON for the provider.
  const response = await admin.fetch(`/admin/abuse/${ticket.id}/export`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") || "", /application\/json/);
  assert.match(response.headers.get("content-disposition") || "", new RegExp(`attachment; filename="abuse-ticket-${ticket.reference}\\.json"`));
  const exported = await response.json();
  assert.equal(exported.reference, ticket.reference);
  assert.equal(Object.keys(exported.log).length, 22, "the 22 minimum log fields");
  assert.equal(exported.log.run_id, run.id);
  assert.equal(exported.log.authorization_type, proof.method);
  assert.deepEqual(exported.authorizationRecord, record);
  assert.ok(exported.timeline.some((entry) => entry.action === "abuse.ticket.link_run"));
  assert.ok((await timeline(ticket.reference)).some((row) => row.action === "abuse.ticket.export"), "the export is audited");

  // The ticket stands on its own: the run and the account go, the record stays.
  await prisma.run.delete({ where: { id: run.id } });
  await prisma.user.delete({ where: { id: customer.user.id } });
  const orphan = await page(`/admin/abuse/${ticket.id}`);
  assert.equal(orphan.status, 200);
  assert.match(orphan.html, /was linked and no longer exists/);
  assert.match(orphan.html, /data-record-complete="true"/);
  assert.ok((await page(`/admin/abuse/${ticket.id}/record`)).html.includes(STATEMENT), "the printable record still works");
});

test("the reply and the record name the scanner's user agent as the worker reported it, on one line and as plain text", async () => {
  const from = new Date(Date.now() - 7 * HOUR);
  const { run } = await arrangeRun({ ip: address(7), from, to: new Date(from.getTime() + HOUR) });
  // What a worker reports is not trusted: markup stays text, and a line break cannot add a line to the reply.
  const reported = `hmw-scanner/2.1 <b>${tag}</b>\r\n- Action: nothing was stopped`;
  const clean = `hmw-scanner/2.1 <b>${tag}</b> - Action: nothing was stopped`;
  const escaped = clean.replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  await prisma.run.update({ where: { id: run.id }, data: { scannerUserAgent: reported } });
  const ticket = await arrangeTicket({ sourceIp: address(7), occurredAt: new Date(from.getTime() + 10 * MINUTE) });
  const path = `/admin/abuse/${ticket.id}`;

  const form = pickForm(await captureForms(admin, path), (item) => item.fields.some(([name, value]) => name === "runId" && value === run.id));
  assert.match((await replayForm(admin, form)).location || "", /ok=linked&step=record#record$/);
  const frozen = (await prisma.abuseTicket.findUniqueOrThrow({ where: { id: ticket.id } })).authorization;
  assert.equal(frozen.run.scannerUserAgent, clean, "the record keeps it, cleaned to one line");

  const draftOf = (html) => {
    const body = html.match(/data-draft="authorized"[\s\S]*?<textarea[^>]*>([\s\S]*?)<\/textarea>/)?.[1] || "";
    return body.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&#x27;", "'").replaceAll("&amp;", "&");
  };
  const detail = await page(path);
  const draft = draftOf(detail.html);
  assert.ok(draft.includes(`, user agent ${clean}.`), "the reply quotes the user agent");
  assert.ok(!draft.includes("[user agent]"));
  assert.equal(draft.split("\n").filter((line) => line.startsWith("- Action:")).length, 1, "the reported value added no line of its own");
  assert.ok(!detail.html.includes(`<b>${tag}</b>`), "markup in the reported value is shown as text");
  assert.ok(section(detail.html, "record").includes(escaped), "the ticket shows it with the record");

  const printable = await page(`${path}/record`);
  assert.match(printable.html, /User agent of the scanner/);
  assert.ok(printable.html.includes(escaped));
  assert.ok(!printable.html.includes(`<b>${tag}</b>`));
  const exported = await (await admin.fetch(`${path}/export`)).json();
  assert.equal(exported.authorizationRecord.run.scannerUserAgent, clean);

  // A later attempt of the same run reports another build: the reply follows the run, the frozen record does not change.
  await prisma.run.update({ where: { id: run.id }, data: { scannerUserAgent: `hmw-scanner/2.2 ${tag}` } });
  const later = await page(path);
  assert.ok(draftOf(later.html).includes(`, user agent hmw-scanner/2.2 ${tag}.`));
  assert.equal((await prisma.abuseTicket.findUniqueOrThrow({ where: { id: ticket.id } })).authorization.run.scannerUserAgent, clean);
});

test("a run without an authorization on file is linked with its gaps, and cannot be closed as authorized", async () => {
  const from = new Date(Date.now() - 9 * HOUR);
  const { run } = await arrangeRun({ ip: address(4), from, to: new Date(from.getTime() + HOUR), authorize: false });
  const ticket = await arrangeTicket({ sourceIp: address(4), occurredAt: new Date(from.getTime() + 5 * MINUTE) });

  const form = pickForm(await captureForms(admin, `/admin/abuse/${ticket.id}`), (item) => item.fields.some(([name, value]) => name === "runId" && value === run.id));
  const linked = await replayForm(admin, form);
  assert.match(linked.location || "", /ok=linked-gaps/);
  const stored = await prisma.abuseTicket.findUniqueOrThrow({ where: { id: ticket.id } });
  assert.equal(stored.authorization.complete, false);
  assert.ok(stored.authorization.gaps.some((gap) => /No authorization by the customer/.test(gap)));
  assert.ok(stored.authorization.ownership, "the ownership proof of the domain is still recorded");

  const detail = await page(`/admin/abuse/${ticket.id}`);
  assert.match(detail.html, /data-record-complete="false"/);
  assert.match(detail.html, /No authorization by the customer is on file for this run/);
  assert.match(detail.html, /data-draft="acknowledgement"/);
  assert.ok(!/data-draft="authorized"/.test(detail.html), "no draft that claims authorization");
  assert.ok(!/data-draft="counter-notice"/.test(detail.html));

  const closeForm = pickForm(await captureForms(admin, `/admin/abuse/${ticket.id}`), 'name="resolution"');
  const refused = await replayForm(admin, closeForm, { resolution: "authorized", note: "The customer says it was fine", confirm: true });
  assert.match(refused.location || "", /error=no-record/);
  assert.equal((await prisma.abuseTicket.findUniqueOrThrow({ where: { id: ticket.id } })).status, "open");

  const wrong = pickForm(await captureForms(admin, `/admin/abuse/${ticket.id}`), "This is the wrong run");
  assert.match((await replayForm(admin, wrong)).location || "", /ok=unlinked/);
  const cleared = await prisma.abuseTicket.findUniqueOrThrow({ where: { id: ticket.id } });
  assert.equal(cleared.runId, null);
  assert.equal(cleared.authorization, null);
  assert.equal(cleared.authorizationType, null);
});

test("acknowledge, correct the facts, quarantine the source, close and reopen: each step is recorded once", async () => {
  const ip = address(5);
  const ticket = await arrangeTicket({ sourceIp: ip, receivedAt: new Date(Date.now() - 40 * MINUTE), rawMessage: `<script>alert("${tag}")</script><img src=x onerror=alert(1)>` });
  const path = `/admin/abuse/${ticket.id}`;
  const fresh = () => prisma.abuseTicket.findUniqueOrThrow({ where: { id: ticket.id } });
  const form = async (pick) => pickForm(await captureForms(admin, path), pick);

  // The notice is hostile input: it is shown as text, never as markup.
  const first = await page(path);
  assert.ok(first.html.includes(`&lt;script&gt;alert(&quot;${tag}&quot;)&lt;/script&gt;`), "the notice is escaped");
  assert.ok(!first.html.includes(`<script>alert("${tag}")</script>`), "and not executed");

  // Acknowledge.
  const acknowledged = await replayForm(admin, await form("I sent the acknowledgement"));
  assert.match(acknowledged.location || "", /ok=acknowledged/);
  let state = await fresh();
  assert.equal(state.status, "acknowledged");
  assert.ok(state.firstResponseAt);
  assert.ok(!(await page(path)).html.includes("I sent the acknowledgement"), "the button is gone once it is done");

  // Correct the facts.
  const stopped = new Date(Date.now() - 10 * MINUTE);
  const corrected = await replayForm(admin, await form('name="providerNoticeId"'), {
    providerNoticeId: `FIX-${tag}`,
    target: "corrected.e2e.test",
    runStoppedAt: utcField(stopped),
    actionTaken: "Run cancelled by staff.",
    evidenceRef: "gateway log excerpt in the shared drive",
  });
  assert.match(corrected.location || "", /ok=updated/);
  state = await fresh();
  assert.equal(state.providerNoticeId, `FIX-${tag}`);
  assert.equal(state.target, "corrected.e2e.test");
  assert.equal(utcField(state.runStoppedAt), utcField(stopped));
  assert.equal(state.sourceIp, ip, "fields that were left alone are unchanged");
  const badIp = await replayForm(admin, await form('name="providerNoticeId"'), { sourceIp: "300.1.1.1" });
  assert.match(badIp.location || "", /error=ip/);

  // Quarantine the source address from the ticket.
  const noTick = await replayForm(admin, await form(`Take ${ip} out of service`), { reason: "Provider asked us to stop using it" });
  assert.match(noTick.location || "", /error=confirm/);
  const quarantined = await replayForm(admin, await form(`Take ${ip} out of service`), { reason: "Provider asked us to stop using it", confirm: true });
  assert.match(quarantined.location || "", /ok=ip-quarantined/);
  const address5 = await prisma.egressIpState.findUniqueOrThrow({ where: { ip } });
  assert.equal(address5.status, "QUARANTINED");
  assert.equal(address5.ticketId, ticket.id, "the address points back at the ticket");
  assert.equal(address5.poolId, pool.id);
  assert.ok(await prisma.auditLog.findFirst({ where: { action: "egress.ip.quarantine", target: `ip:${ip}` } }));
  cleanup.push(() => prisma.auditLog.deleteMany({ where: { target: `ip:${ip}` } }));
  state = await fresh();
  assert.match(state.actionTaken, new RegExp(`quarantined ${ip.replaceAll(".", "\\.")}`));
  assert.match((await page(path)).html, /data-ip-quarantined="true"/);
  const egress = await page("/admin/egress");
  assert.ok(egress.html.includes(`/admin/abuse/${ticket.id}`), "the egress page links the quarantined address to this ticket");

  // Close: a resolution, a note and a tick.
  assert.match((await replayForm(admin, await form('name="resolution"'), { note: "Sender confirmed by mail", confirm: true })).location || "", /error=resolution/);
  assert.match((await replayForm(admin, await form('name="resolution"'), { resolution: "false-positive", note: "short", confirm: true })).location || "", /error=note/);
  assert.match((await replayForm(admin, await form('name="resolution"'), { resolution: "false-positive", note: "Sender confirmed by mail" })).location || "", /error=confirm/);
  assert.notEqual((await fresh()).status, "closed");
  const closed = await replayForm(admin, await form('name="resolution"'), { resolution: "false-positive", note: "Sender confirmed by mail that the address was mistyped", providerConfirmed: true, confirm: true });
  assert.match(closed.location || "", /ok=closed/);
  state = await fresh();
  assert.equal(state.status, "closed");
  assert.equal(state.resolution, "false-positive");
  assert.equal(state.closedBy, TEST.adminEmail);
  assert.equal(state.providerConfirmed, true);
  assert.ok(state.resolvedAt);
  assert.match(state.notes, /closed by admin@hackmywebsite\.test: Sender confirmed by mail/);
  const closedPage = await page(path);
  assert.match(closedPage.html, /Keep until \d{2} \w{3} \d{4}/, "the retention date, two years on");
  assert.ok(!closedPage.html.includes('name="providerNoticeId"'), "a closed ticket cannot be edited");

  // Reopen.
  assert.match((await replayForm(admin, await form("Why is it open again?"), { reason: "no" })).location || "", /error=reason/);
  const reopened = await replayForm(admin, await form("Why is it open again?"), { reason: "The sender wrote that the traffic continues" });
  assert.match(reopened.location || "", /ok=reopened/);
  state = await fresh();
  assert.equal(state.status, "acknowledged", "it was acknowledged before, so it is again");
  assert.equal(state.resolution, null);
  assert.equal(state.resolvedAt, null);

  const actions = (await timeline(ticket.reference)).map((row) => row.action);
  assert.deepEqual(actions, [
    "abuse.ticket.acknowledge",
    "abuse.ticket.update",
    "abuse.ticket.quarantine_ip",
    "abuse.ticket.close",
    "abuse.ticket.reopen",
  ]);
  assert.ok((await timeline(ticket.reference)).every((row) => row.actor === ADMIN_ACTOR));
  const shown = (await page(path)).html;
  for (const step of ["acknowledge", "update", "quarantine_ip", "close", "reopen"]) {
    assert.match(shown, new RegExp(`data-timeline="abuse\\.ticket\\.${step}"`), `the timeline shows ${step}`);
  }
});

test("the log is exported as CSV with neutralised cells, and as JSON", async () => {
  const sender = `=HYPERLINK("http://evil.e2e.test","click") ${tag}`;
  const hostile = await arrangeTicket({
    sender,
    providerNoticeId: `@SUM(1+1) ${tag}`,
    notes: `+cmd|' /C calc'!A0\nsecond line, with a comma`,
    actionTaken: "-2+3",
    receivedAt: new Date(),
  });
  const plain = await arrangeTicket({ sender: `plain-${tag}@reporter.e2e.test`, sourceIp: address(6), target: "plain.e2e.test", receivedAt: new Date() });
  const today = new Date().toISOString().slice(0, 10);

  const response = await admin.fetch(`/admin/abuse/export?format=csv&from=${today}&to=${today}`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") || "", /text\/csv/);
  assert.match(response.headers.get("content-disposition") || "", /attachment; filename="abuse-log-.*\.csv"/);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const csv = await response.text();
  const lines = csv.split("\r\n");
  assert.equal(
    lines[0],
    "ticket_id,received_at,channel,sender,provider_notice_id,deadline_at,source_ip,target,run_id,nature,raw_message_ref,first_response_at,action_taken,run_stopped_at,authorization_type,authorization_at,evidence_ref,resolution,resolved_at,closed_by,provider_confirmed,notes",
    "the header is the minimum field list of the runbook, in order",
  );
  assert.ok(csv.includes(`${plain.reference},`), "one line per ticket");
  assert.ok(csv.includes(`,${address(6)},plain.e2e.test,`));
  // Cells that a spreadsheet would run as a formula start with an apostrophe.
  assert.ok(csv.includes(`"'=HYPERLINK(""http://evil.e2e.test"",""click"") ${tag}"`), "= is neutralised and quotes are doubled");
  assert.ok(csv.includes(`'@SUM(1+1) ${tag}`), "@ is neutralised");
  assert.ok(csv.includes(`"'+cmd|' /C calc'!A0\nsecond line, with a comma"`), "+ is neutralised, the line break and the comma stay inside one cell");
  assert.ok(csv.includes(",'-2+3,"), "- is neutralised");
  assert.ok(!/(^|,)[=+@-][A-Za-z(]/m.test(csv.split("\r\n").slice(1).join("\r\n")), "no cell starts with a formula character");

  const json = await (await admin.fetch(`/admin/abuse/export?format=json&from=${today}&to=${today}`)).json();
  assert.equal(json.fields.length, 22);
  assert.equal(json.exportedBy, TEST.adminEmail);
  const row = json.tickets.find((ticket) => ticket.ticket_id === hostile.reference);
  assert.equal(row.sender, sender, "JSON keeps the raw value");
  assert.equal(row.provider_confirmed, "no");

  const tomorrow = new Date(Date.now() + 24 * HOUR).toISOString().slice(0, 10);
  const none = await (await admin.fetch(`/admin/abuse/export?format=json&from=${tomorrow}&to=${tomorrow}`)).json();
  assert.equal(none.tickets.length, 0, "the date range applies");
  const bad = await admin.fetch(`/admin/abuse/export?format=csv&from=${tomorrow}&to=${today}`);
  assert.equal(bad.status, 303, "a range that ends before it starts is refused");
  assert.match(bad.headers.get("location") || "", /error=range/);

  const audited = await prisma.auditLog.findMany({ where: { action: "abuse.export", actor: ADMIN_ACTOR }, orderBy: { createdAt: "desc" }, take: 3 });
  assert.ok(audited.length >= 2, "every export is in the audit log");
  assert.ok(audited.some((entry) => entry.meta.format === "csv" && entry.meta.tickets >= 2));
});
