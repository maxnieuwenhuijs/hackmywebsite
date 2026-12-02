// The abuse desk's rules as plain functions (src/lib/abuse.ts): the provider export,
// address and time handling, the deadline, the frozen authorization record, the reply
// drafts, and what a stop did to a run and who pays for it. No app, no database.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CHARGE_CASES,
  CHARGE_TEXT,
  HOLD_ATTENTION_DAYS,
  LOG_FIELDS,
  STOP_RESULT_TEXT,
  authorizationSummary,
  buildAuthorizationSnapshot,
  chargeCase,
  cidrAddresses,
  cleanUserAgent,
  coversMoment,
  csvCell,
  deadlineState,
  defaultDeadline,
  ipInCidr,
  isOldHold,
  isOpenRun,
  isOverdue,
  isPublicIpv4,
  isWorkingRun,
  logRow,
  methodLabel,
  normalizeIp,
  normalizeTarget,
  oldHoldCutoff,
  parseCidr,
  parseUtcDay,
  parseUtcInput,
  readSnapshot,
  replyDrafts,
  retainUntil,
  runStanding,
  senderDomain,
  standingSentence,
  stopLine,
  stopResult,
  ticketReference,
  ticketsCsv,
  toCsv,
} from "../../src/lib/abuse.ts";

const HOUR = 60 * 60 * 1000;
const at = (iso) => new Date(iso);

// ---------------------------------------------------------------------------
// The provider export
// ---------------------------------------------------------------------------

test("a CSV cell that a spreadsheet would run as a formula is neutralised", () => {
  assert.equal(csvCell("=1+1"), "'=1+1");
  assert.equal(csvCell("+1"), "'+1");
  assert.equal(csvCell("-1"), "'-1");
  assert.equal(csvCell("@SUM(A1)"), "'@SUM(A1)");
  assert.equal(csvCell("\tcmd"), "'\tcmd");
  assert.equal(csvCell("\rcmd"), "\"'\rcmd\"");
  assert.equal(csvCell('=HYPERLINK("http://x","y")'), "\"'=HYPERLINK(\"\"http://x\"\",\"\"y\"\")\"");
});

test("ordinary CSV cells are left alone, and quoted only when they must be", () => {
  assert.equal(csvCell("soc@example.com"), "soc@example.com");
  assert.equal(csvCell("203.0.113.10"), "203.0.113.10");
  assert.equal(csvCell("a,b"), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell("line one\nline two"), '"line one\nline two"');
  assert.equal(csvCell(null), "");
  assert.equal(csvCell(undefined), "");
  assert.equal(csvCell(42), "42");
  assert.equal(csvCell("2026-12-02T10:00:00.000Z"), "2026-12-02T10:00:00.000Z");
});

test("CSV lines end in CRLF and the header is escaped like any other row", () => {
  assert.equal(toCsv(["a", "b"], [["1", "x,y"], ["=2", ""]]), 'a,b\r\n1,"x,y"\r\n\'=2,\r\n');
});

const ticket = (overrides = {}) => ({
  id: "ticket-id",
  reference: "AB-20261202-7K3Q",
  receivedAt: at("2026-12-02T10:00:00.000Z"),
  channel: "email",
  sender: "abusedesk@global.leaseweb.com",
  providerNoticeId: "LSW-1",
  deadlineAt: at("2026-12-03T10:00:00.000Z"),
  sourceIp: "203.0.113.10",
  target: "shop.example.com",
  runId: "run-1",
  nature: "scan",
  rawMessage: "the notice",
  firstResponseAt: null,
  actionTaken: null,
  runStoppedAt: null,
  authorizationType: "dns",
  authorizationAt: at("2026-11-20T08:00:00.000Z"),
  evidenceRef: null,
  resolution: null,
  resolvedAt: null,
  closedBy: null,
  providerConfirmed: false,
  notes: null,
  ...overrides,
});

test("the log row holds the runbook's minimum fields, in the runbook's order", () => {
  assert.deepEqual([...LOG_FIELDS], [
    "ticket_id", "received_at", "channel", "sender", "provider_notice_id", "deadline_at", "source_ip", "target", "run_id", "nature",
    "raw_message_ref", "first_response_at", "action_taken", "run_stopped_at", "authorization_type", "authorization_at", "evidence_ref",
    "resolution", "resolved_at", "closed_by", "provider_confirmed", "notes",
  ]);
  const row = logRow(ticket(), "https://app.example");
  assert.deepEqual(Object.keys(row), [...LOG_FIELDS]);
  assert.equal(row.ticket_id, "AB-20261202-7K3Q");
  assert.equal(row.received_at, "2026-12-02T10:00:00.000Z");
  assert.equal(row.raw_message_ref, "https://app.example/admin/abuse/ticket-id/export");
  assert.equal(row.provider_confirmed, "no");
  assert.equal(row.first_response_at, "", "an empty value is an empty cell, never the word null");
  assert.equal(logRow(ticket({ rawMessage: null, providerConfirmed: true }), "x").raw_message_ref, "");
  assert.equal(logRow(ticket({ providerConfirmed: true }), "x").provider_confirmed, "yes");
});

test("the ticket log is one CSV line per ticket under the field header", () => {
  const csv = ticketsCsv([ticket(), ticket({ reference: "AB-20261202-AAAA", sender: "=evil()" })], "https://app.example");
  const lines = csv.trimEnd().split("\r\n");
  assert.equal(lines.length, 3);
  assert.equal(lines[0], LOG_FIELDS.join(","));
  assert.ok(lines[1].startsWith("AB-20261202-7K3Q,2026-12-02T10:00:00.000Z,email,abusedesk@global.leaseweb.com,LSW-1,"));
  assert.ok(lines[2].includes(",'=evil(),"));
});

// ---------------------------------------------------------------------------
// Addresses
// ---------------------------------------------------------------------------

test("a CIDR is accepted only on its network address", () => {
  assert.deepEqual(parseCidr("203.0.113.0/28"), { base: 3405803776, prefix: 28, size: 16, text: "203.0.113.0/28" });
  assert.equal(parseCidr("203.0.113.5/28"), null, "not aligned");
  assert.equal(parseCidr("203.0.113.0/33"), null);
  assert.equal(parseCidr("203.0.113.0"), null);
  assert.equal(parseCidr("300.0.113.0/28"), null);
  assert.equal(parseCidr(" 198.51.100.8/30 ").text, "198.51.100.8/30");
});

test("an address is matched to its range and a range lists its addresses", () => {
  assert.equal(ipInCidr("203.0.113.15", "203.0.113.0/28"), true);
  assert.equal(ipInCidr("203.0.113.16", "203.0.113.0/28"), false);
  assert.equal(ipInCidr("not-an-ip", "203.0.113.0/28"), false);
  assert.deepEqual(cidrAddresses("198.51.100.8/30"), ["198.51.100.8", "198.51.100.9", "198.51.100.10", "198.51.100.11"]);
  assert.equal(cidrAddresses("198.51.100.0/24").length, 256);
  assert.equal(cidrAddresses("198.51.100.0/24", 16).length, 16, "the limit applies");
  assert.deepEqual(cidrAddresses("garbage"), []);
});

test("addresses and targets from a notice are cleaned up or refused", () => {
  assert.equal(normalizeIp(" 203.0.113.10 "), "203.0.113.10");
  assert.equal(normalizeIp("203.0.113.010"), "203.0.113.10");
  assert.equal(normalizeIp("2001:DB8::1"), "2001:db8::1");
  for (const junk of ["", "999.1.1.1", "203.0.113", "example.com", "1.2.3.4; DROP TABLE", null, undefined]) {
    assert.equal(normalizeIp(junk), null, JSON.stringify(junk));
  }
  assert.equal(normalizeTarget("https://Shop.Example.com:8443/login?next=/"), "shop.example.com");
  assert.equal(normalizeTarget("shop.example.com"), "shop.example.com");
  assert.equal(normalizeTarget("  "), null);
  assert.equal(normalizeTarget("<script>alert(1)</script>"), null);
  assert.equal(isPublicIpv4("203.0.113.10"), true);
  for (const internal of ["10.0.0.1", "127.0.0.1", "169.254.169.254", "172.16.5.4", "192.168.1.1", "100.64.0.1", "224.0.0.1", "0.0.0.0"]) {
    assert.equal(isPublicIpv4(internal), false, internal);
  }
  assert.equal(senderDomain("abusedesk@global.leaseweb.com"), "global.leaseweb.com");
  assert.equal(senderDomain("LeaseWeb Abuse <noreply_abuse@NL.leaseweb.com>"), "nl.leaseweb.com");
  assert.equal(senderDomain("phone call"), null);
});

// ---------------------------------------------------------------------------
// Time
// ---------------------------------------------------------------------------

test("form times are read as UTC", () => {
  assert.equal(parseUtcInput("2026-12-02T14:05").toISOString(), "2026-12-02T14:05:00.000Z");
  assert.equal(parseUtcInput("2026-12-02 14:05:30").toISOString(), "2026-12-02T14:05:30.000Z");
  assert.equal(parseUtcInput("2026-12-02T14:05:00.000Z").toISOString(), "2026-12-02T14:05:00.000Z");
  for (const junk of ["", "yesterday", "2026-13-45T99:99", "1970-01-01T00:00", null]) assert.equal(parseUtcInput(junk), null, JSON.stringify(junk));
  assert.equal(parseUtcDay("2026-12-02").toISOString(), "2026-12-02T00:00:00.000Z");
  assert.equal(parseUtcDay("2026-12-02", true).toISOString(), "2026-12-02T23:59:59.999Z");
  assert.equal(parseUtcDay("02-12-2026"), null);
});

test("a ticket is overdue only while it is open and past its deadline", () => {
  const now = at("2026-12-02T12:00:00.000Z");
  const deadline = (hours) => new Date(now.getTime() + hours * HOUR);
  assert.equal(deadlineState(deadline(-1), now, false).tone, "overdue");
  assert.equal(deadlineState(deadline(-1), now, false).msLeft, -HOUR);
  assert.equal(deadlineState(deadline(3), now, false).tone, "urgent", "inside the four hours the runbook gives for the answer");
  assert.equal(deadlineState(deadline(20), now, false).tone, "soon");
  assert.equal(deadlineState(deadline(48), now, false).tone, "ok");
  assert.equal(deadlineState(null, now, false).tone, "none");
  assert.equal(deadlineState(deadline(-100), now, true).tone, "done", "a closed ticket is never overdue");
  assert.equal(isOverdue({ deadlineAt: deadline(-1), status: "open" }, now), true);
  assert.equal(isOverdue({ deadlineAt: deadline(-1), status: "acknowledged" }, now), true);
  assert.equal(isOverdue({ deadlineAt: deadline(-1), status: "closed" }, now), false);
  assert.equal(isOverdue({ deadlineAt: deadline(1), status: "open" }, now), false);
});

test("a notice without a deadline gets 24 hours, and a closed ticket is kept two years", () => {
  assert.equal(defaultDeadline(at("2026-12-02T10:00:00.000Z")).toISOString(), "2026-12-03T10:00:00.000Z");
  assert.equal(retainUntil(at("2026-12-02T10:00:00.000Z")).toISOString(), "2028-12-02T10:00:00.000Z");
  assert.equal(retainUntil(null), null);
});

test("a run covers a reported moment only when it was active then, give or take the clock margin", () => {
  const from = at("2026-12-02T10:00:00.000Z");
  const to = at("2026-12-02T11:00:00.000Z");
  const margin = 15 * 60 * 1000;
  assert.equal(coversMoment(from, to, at("2026-12-02T10:30:00.000Z"), margin), true);
  assert.equal(coversMoment(from, to, at("2026-12-02T09:50:00.000Z"), margin), true, "ten minutes early is inside the margin");
  assert.equal(coversMoment(from, to, at("2026-12-02T09:40:00.000Z"), margin), false);
  assert.equal(coversMoment(from, to, at("2026-12-02T11:20:00.000Z"), margin), false);
  assert.equal(coversMoment(from, null, at("2026-12-05T00:00:00.000Z"), margin), true, "a run that has not finished is still going");
  assert.equal(coversMoment(null, to, at("2026-12-02T10:30:00.000Z"), margin), false, "a run that never started sent nothing");
});

test("a ticket reference names the day and avoids characters people misread", () => {
  const reference = ticketReference(at("2026-12-02T23:59:00.000Z"), Uint8Array.from([0, 7, 200, 255]));
  assert.match(reference, /^AB-20261202-[2-9A-HJ-NP-Z]{4}$/);
  assert.ok(!/[01IO]/.test(reference.slice(12)), "no 0, 1, I or O");
  assert.notEqual(ticketReference(at("2026-12-02T10:00:00.000Z"), Uint8Array.from([1, 2, 3, 4])), reference);
});

// ---------------------------------------------------------------------------
// The authorization record
// ---------------------------------------------------------------------------

const run = (overrides = {}) => ({
  id: "run-1",
  url: "https://shop.example.com/",
  host: "shop.example.com",
  tier: "PENTEST",
  mode: "PENTEST",
  status: "COMPLETE",
  customerBudgetCents: 20_000,
  queuedAt: at("2026-12-02T09:50:00.000Z"),
  startedAt: at("2026-12-02T10:00:00.000Z"),
  finishedAt: at("2026-12-02T11:00:00.000Z"),
  egressIp: "203.0.113.10",
  egressRange: "203.0.113.0/28",
  ...overrides,
});

const authorization = (overrides = {}) => ({
  id: "auth-1",
  accountEmail: "owner@example.com",
  hostname: "shop.example.com",
  url: "https://shop.example.com/",
  tier: "PENTEST",
  mode: "PENTEST",
  aggressive: false,
  statementVersion: "2026-12",
  statementHash: "hash",
  statement: "I authorize this assessment.",
  ownershipProofId: "proof-1",
  ownership: { proofId: "proof-1" },
  ip: "198.51.100.7",
  userAgent: "Browser",
  acceptedAt: at("2026-12-02T09:50:00.000Z"),
  recheckedAt: null,
  recheck: null,
  ...overrides,
});

const proof = (overrides = {}) => ({
  id: "proof-1",
  accountEmail: "owner@example.com",
  hostname: "shop.example.com",
  method: "dns",
  evidence: { record: "hmw-verify=abc" },
  evidenceHash: "evidence-hash",
  scope: null,
  ip: null,
  userAgent: null,
  verifiedAt: at("2026-11-20T08:00:00.000Z"),
  validUntil: at("2027-02-18T08:00:00.000Z"),
  revokedAt: null,
  revokedBy: null,
  revokedReason: null,
  ...overrides,
});

const snapshot = (input = {}) =>
  buildAuthorizationSnapshot({
    now: at("2026-12-02T12:00:00.000Z"),
    run: run(),
    account: { userId: "user-1", email: "owner@example.com" },
    authorization: authorization(),
    proof: proof(),
    domain: null,
    ...input,
  });

test("a record is complete with the customer's authorization and the ownership proof behind it", () => {
  const record = snapshot();
  assert.equal(record.complete, true);
  assert.deepEqual(record.gaps, []);
  assert.equal(record.frozenAt, "2026-12-02T12:00:00.000Z");
  assert.equal(record.run.startedAt, "2026-12-02T10:00:00.000Z");
  assert.equal(record.authorization.statement, "I authorize this assessment.");
  assert.equal(record.ownership.method, "dns");
  assert.deepEqual(authorizationSummary(record), { type: "dns", at: at("2026-11-20T08:00:00.000Z") });
  assert.deepEqual(readSnapshot(JSON.parse(JSON.stringify(record))), record, "it survives being stored as JSON");
  assert.equal(readSnapshot({ anything: "else" }), null);
  assert.equal(readSnapshot(null), null);
});

test("a www run on a bare-domain proof is in scope", () => {
  assert.equal(snapshot({ run: run({ host: "www.shop.example.com" }), authorization: authorization({ hostname: "www.shop.example.com" }) }).complete, true);
});

test("every way a record can fall short is named as a gap", () => {
  const gaps = (input) => snapshot(input).gaps.join(" | ");
  assert.match(gaps({ authorization: null }), /No authorization by the customer is on file/);
  assert.match(gaps({ proof: null }), /No ownership proof is on file/);
  assert.match(gaps({ proof: proof({ revokedAt: at("2026-12-01T00:00:00.000Z") }) }), /revoked on 2026-12-01/);
  assert.match(gaps({ proof: proof({ validUntil: at("2026-12-01T00:00:00.000Z") }) }), /had expired when the run started/);
  assert.match(gaps({ authorization: authorization({ hostname: "other.example.com" }) }), /names other\.example\.com, the run targeted shop\.example\.com/);
  assert.match(gaps({ proof: proof({ hostname: "other.example.com" }) }), /proof is for other\.example\.com/);
  for (const input of [{ authorization: null }, { proof: null }, { proof: proof({ revokedAt: new Date() }) }]) {
    assert.equal(snapshot(input).complete, false);
  }
  assert.deepEqual(authorizationSummary(snapshot({ authorization: null, proof: null })), { type: null, at: null });
});

test("ownership methods have a label a provider understands", () => {
  assert.equal(methodLabel("dns"), "DNS TXT record");
  assert.equal(methodLabel("EMAIL"), "Code sent to a mailbox at the domain");
  assert.equal(methodLabel("something-new"), "something-new");
  assert.equal(methodLabel(null), "not recorded");
});

// ---------------------------------------------------------------------------
// Reply drafts
// ---------------------------------------------------------------------------

const draftTicket = (overrides = {}) => ({
  reference: "AB-20261202-7K3Q",
  receivedAt: at("2026-12-02T10:00:00.000Z"),
  providerNoticeId: "LSW-1",
  deadlineAt: at("2026-12-03T10:00:00.000Z"),
  sourceIp: "203.0.113.10",
  target: "shop.example.com",
  runStoppedAt: null,
  actionTaken: null,
  ...overrides,
});
const facts = { abuseEmail: "abuse@hackmywebsite.ai", abusePhone: "+31 20 000 0000", officerName: "Sam Example" };

test("the acknowledgement is filled from the ticket", () => {
  const { acknowledgement, authorized, counterNotice } = replyDrafts({ ticket: draftTicket(), facts, snapshot: null });
  assert.equal(acknowledgement.subject, "Re: abuse notice LSW-1 - acknowledgement");
  assert.match(acknowledgement.body, /We have opened ticket AB-20261202-7K3Q and are investigating the traffic from 203\.0\.113\.10 to shop\.example\.com\./);
  assert.match(acknowledgement.body, /Our abuse officer is Sam Example, reachable at abuse@hackmywebsite\.ai \/ \+31 20 000 0000\./);
  assert.match(acknowledgement.body, /by 03 Dec 2026, 10:00 UTC, within the deadline you set/);
  assert.equal(authorized, null, "without a record there is no draft that claims authorization");
  assert.equal(counterNotice, null);
});

test("what the ticket does not know stays in square brackets", () => {
  const { acknowledgement } = replyDrafts({
    ticket: draftTicket({ providerNoticeId: null, deadlineAt: null, sourceIp: null, target: null }),
    facts: { abuseEmail: "abuse@hackmywebsite.ai", abusePhone: null, officerName: null },
    snapshot: null,
  });
  assert.equal(acknowledgement.subject, "Re: abuse notice AB-20261202-7K3Q - acknowledgement", "our own reference when they gave none");
  for (const placeholder of ["[source IP]", "[target]", "[your name]", "[phone]", "[time, ask the sender for the deadline]"]) {
    assert.ok(acknowledgement.body.includes(placeholder), placeholder);
  }
});

test("the authorized reply states only what the record and the ticket show", () => {
  const complete = snapshot();
  const open = replyDrafts({ ticket: draftTicket(), facts, snapshot: complete });
  assert.equal(open.authorized.subject, "Re: abuse notice LSW-1 - authorized security assessment, traffic stopped/explained");
  assert.match(open.authorized.body, /authorized security assessment for the owner of shop\.example\.com/);
  assert.match(open.authorized.body, /Source IP: 203\.0\.113\.10, run id run-1, scan window 02 Dec 2026, 10:00 UTC to 02 Dec 2026, 11:00 UTC/);
  assert.match(open.authorized.body, /Authorization: DNS TXT record from the target owner, recorded 20 Nov 2026, 08:00 UTC/);
  assert.match(open.authorized.body, /Scope: shop\.example\.com only \(plus www\), pentest tier, no tests that change data\./);
  assert.match(open.authorized.body, /Action: the run ended at 02 Dec 2026, 11:00 UTC/, "no stop is claimed when none was recorded");
  assert.ok(!/the run was stopped at/.test(open.authorized.body));
  assert.match(open.authorized.body, /\[user agent\]/, "what we do not record is left for staff to fill in");
  assert.match(open.counterNotice.body, /We contest this notice/);

  const stopped = replyDrafts({ ticket: draftTicket({ runStoppedAt: at("2026-12-02T10:40:00.000Z") }), facts, snapshot: complete });
  assert.match(stopped.authorized.body, /Action: the run was stopped at 02 Dec 2026, 10:40 UTC\./);

  const running = replyDrafts({ ticket: draftTicket(), facts, snapshot: snapshot({ run: run({ finishedAt: null }) }) });
  assert.match(running.authorized.body, /scan window 02 Dec 2026, 10:00 UTC to still running/);
  assert.match(running.authorized.body, /Action: \[say what was stopped or changed, and when\]/);

  const withGaps = replyDrafts({ ticket: draftTicket(), facts, snapshot: snapshot({ authorization: null }) });
  assert.equal(withGaps.authorized, null, "a record with gaps gives no authorized reply");
  assert.equal(withGaps.counterNotice, null);
});

test("the reply follows the run as it is now, and a stop order is not called a stopped run", () => {
  // The record was frozen while the run was still going. The ticket got its stop time when the order was given.
  const frozenRunning = snapshot({ run: run({ status: "RUNNING", finishedAt: null }) });
  const ordered = draftTicket({ runStoppedAt: at("2026-12-02T10:40:00.000Z") });

  const stopping = replyDrafts({ ticket: ordered, facts, snapshot: frozenRunning, run: { status: "RUNNING", finishedAt: null } });
  assert.match(stopping.authorized.body, /scan window 02 Dec 2026, 10:00 UTC to still running/);
  assert.match(stopping.authorized.body, /Action: a stop was ordered at 02 Dec 2026, 10:40 UTC and the run ends within ten minutes of that order\./);
  assert.ok(!/the run was stopped at/.test(stopping.authorized.body), "the worker has not confirmed yet");

  const ended = replyDrafts({ ticket: ordered, facts, snapshot: frozenRunning, run: { status: "CANCELLED", finishedAt: at("2026-12-02T10:43:00.000Z") } });
  assert.match(ended.authorized.body, /scan window 02 Dec 2026, 10:00 UTC to 02 Dec 2026, 10:43 UTC/, "the end of the run comes from the run, not from the frozen record");
  assert.match(ended.authorized.body, /Action: the run was stopped at 02 Dec 2026, 10:40 UTC\./);

  // The run is gone: the frozen record is all there is.
  const gone = replyDrafts({ ticket: ordered, facts, snapshot: snapshot(), run: null });
  assert.match(gone.authorized.body, /scan window 02 Dec 2026, 10:00 UTC to 02 Dec 2026, 11:00 UTC/);
  assert.match(gone.authorized.body, /Action: the run was stopped at 02 Dec 2026, 10:40 UTC\./);
});

test("the reply names the scanner's user agent when the worker reported one, and leaves a blank to fill in when it did not", () => {
  const agent = "hackmywebsite-scanner/1.4 (+https://hackmywebsite.ai/abuse; run run-1)";

  // Reported while the record was frozen: it is part of the record, and stays when the run is gone.
  const frozen = snapshot({ run: run({ scannerUserAgent: agent }) });
  assert.equal(frozen.run.scannerUserAgent, agent);
  assert.deepEqual(readSnapshot(JSON.parse(JSON.stringify(frozen))), frozen);
  const fromRecord = replyDrafts({ ticket: draftTicket(), facts, snapshot: frozen, run: null });
  assert.ok(fromRecord.authorized.body.includes(`scan window 02 Dec 2026, 10:00 UTC to 02 Dec 2026, 11:00 UTC, user agent ${agent}.`));
  assert.ok(!fromRecord.authorized.body.includes("[user agent]"));

  // Reported after the record was frozen: the run as it is now knows it.
  const older = snapshot();
  assert.equal(older.run.scannerUserAgent, null);
  const fromRun = replyDrafts({ ticket: draftTicket(), facts, snapshot: older, run: { status: "COMPLETE", finishedAt: at("2026-12-02T11:00:00.000Z"), scannerUserAgent: agent } });
  assert.ok(fromRun.authorized.body.includes(`user agent ${agent}.`));

  // Not reported at all, or a record from before the field existed: staff fill it in.
  const legacy = JSON.parse(JSON.stringify(older));
  delete legacy.run.scannerUserAgent;
  for (const input of [
    { snapshot: older, run: { status: "COMPLETE", finishedAt: at("2026-12-02T11:00:00.000Z"), scannerUserAgent: null } },
    { snapshot: readSnapshot(legacy), run: { status: "COMPLETE", finishedAt: at("2026-12-02T11:00:00.000Z") } },
    { snapshot: older, run: { status: "COMPLETE", finishedAt: at("2026-12-02T11:00:00.000Z"), scannerUserAgent: "   " } },
  ]) {
    assert.match(replyDrafts({ ticket: draftTicket(), facts, ...input }).authorized.body, /, user agent \[user agent\]\./);
  }
});

test("a run stands waiting, running, stopped or finished", () => {
  for (const status of ["QUEUED", "PENDING_VERIFICATION"]) {
    assert.equal(runStanding(status, false), "waiting", status);
    assert.equal(runStanding(status, true), "waiting", `${status}: a stop time on the ticket does not end a run that waits`);
  }
  for (const status of ["RUNNING", "REPORTING"]) assert.equal(runStanding(status, true), "running", status);
  assert.equal(runStanding("CANCELLED", false), "stopped", "a cancelled run was stopped, by whoever");
  assert.equal(runStanding("FAILED", true), "stopped", "the ticket recorded a stop");
  for (const status of ["COMPLETE", "PARTIAL", "FAILED", "INCONCLUSIVE"]) assert.equal(runStanding(status, false), "finished", status);
});

test("the counter-notice says where the run stands, and promises a pause only while a hold covers the run", () => {
  const complete = snapshot();
  const order = at("2026-12-02T10:40:00.000Z");
  const notice = (run, ticket = draftTicket()) => replyDrafts({ ticket, facts, snapshot: complete, run }).counterNotice.body;

  // Waiting in line: no traffic now. Paused only under a hold.
  const waiting = notice({ status: "QUEUED", finishedAt: null });
  assert.match(waiting, /The run is waiting in line and sends no traffic at the moment\. We can keep it from starting while this is resolved: tell us if you want that\./);
  assert.ok(!/paused/.test(waiting), "no pause is claimed without a hold");
  const parked = notice({ status: "PENDING_VERIFICATION", finishedAt: null, held: true });
  assert.match(parked, /The run is paused: it waits in line, sends no traffic and does not start until this is resolved\./);

  // Running: still going, being paused under a hold, or ending on a stop order.
  const running = notice({ status: "RUNNING", finishedAt: null });
  assert.match(running, /The run is still in progress\. We can pause it at once while this is resolved: tell us if you want that\./);
  const pausing = notice({ status: "REPORTING", finishedAt: null, held: true });
  assert.match(pausing, /The run is being paused: it stops sending traffic within ten minutes and does not start again until this is resolved\./);
  const stopping = notice({ status: "RUNNING", finishedAt: null, held: true }, draftTicket({ runStoppedAt: order }));
  assert.match(stopping, /A stop was ordered at 02 Dec 2026, 10:40 UTC: the run ends within ten minutes of that order and does not start again\./, "a stop order wins over a pause");
  assert.ok(!/until this is resolved/.test(stopping));

  // Stopped: at the time of the order, or when it was cancelled.
  const stopped = notice({ status: "CANCELLED", finishedAt: at("2026-12-02T10:43:00.000Z") }, draftTicket({ runStoppedAt: order }));
  assert.match(stopped, /The run was stopped at 02 Dec 2026, 10:40 UTC and sends no further traffic\./);
  const cancelled = notice({ status: "CANCELLED", finishedAt: at("2026-12-02T10:43:00.000Z") });
  assert.match(cancelled, /The run was stopped at 02 Dec 2026, 10:43 UTC and sends no further traffic\./);

  // Finished by itself: a hold on the customer does not make it paused.
  const finished = notice({ status: "COMPLETE", finishedAt: at("2026-12-02T11:00:00.000Z"), held: true });
  assert.match(finished, /The run ended at 02 Dec 2026, 11:00 UTC and sends no further traffic\./);
  assert.ok(!/paused|until this is resolved/.test(finished));

  // The run is gone: the frozen record is all there is.
  assert.match(notice(null), /The run ended at 02 Dec 2026, 11:00 UTC and sends no further traffic\./);
  assert.equal(
    standingSentence({ run: null, frozenFinishedAt: null, stoppedAt: null }),
    "[say where the run stands: waiting, running, stopped or ended, and since when]",
    "what is not known is left for staff to fill in",
  );

  for (const body of [waiting, parked, running, pausing, stopping, stopped, cancelled, finished]) {
    assert.match(body, /^We contest this notice\./);
    assert.ok(!body.includes("keep the run paused"), "the sentence that ignored the state of the run is gone");
    assert.ok(!body.includes("—"), "no em dash");
  }
});

test("a hold that is open for more than seven days asks for attention", () => {
  const now = at("2026-12-09T12:00:00.000Z");
  assert.equal(HOLD_ATTENTION_DAYS, 7);
  assert.equal(oldHoldCutoff(now).toISOString(), "2026-12-02T12:00:00.000Z");
  assert.equal(isOldHold(at("2026-12-02T11:59:59.000Z"), now), true);
  assert.equal(isOldHold(at("2026-12-02T12:00:00.000Z"), now), false, "seven days exactly is not more than seven");
  assert.equal(isOldHold(at("2026-12-09T11:00:00.000Z"), now), false);
});

test("a user agent is kept to one clean line before it is shown or pasted into a reply", () => {
  assert.equal(cleanUserAgent("  hmw-scanner/1.0  "), "hmw-scanner/1.0");
  assert.equal(cleanUserAgent("line one\r\n- Action: nothing was stopped\tat all"), "line one - Action: nothing was stopped at all", "it cannot add a line of its own to the reply");
  assert.equal(cleanUserAgent("a\u0000b\u001fc\u007fd"), "a b c d");
  assert.equal(cleanUserAgent("x".repeat(500)).length, 300);
  for (const nothing of ["", "   ", "\n", null, undefined, 42, { toString: () => "scanner" }, ["scanner"]]) {
    assert.equal(cleanUserAgent(nothing), null);
  }
});

// ---------------------------------------------------------------------------
// Stopping a run
// ---------------------------------------------------------------------------

const moment = (status, stopRequestedAt = null) => ({ status, stopRequestedAt });
const ORDER = at("2026-12-02T10:30:00.000Z");

test("a run is open while it waits or is being worked on", () => {
  for (const status of ["QUEUED", "PENDING_VERIFICATION", "RUNNING", "REPORTING"]) assert.equal(isOpenRun(status), true, status);
  for (const status of ["COMPLETE", "PARTIAL", "FAILED", "CANCELLED", "INCONCLUSIVE", ""]) assert.equal(isOpenRun(status), false, status);
  assert.deepEqual(["QUEUED", "PENDING_VERIFICATION", "RUNNING", "REPORTING", "CANCELLED"].filter(isWorkingRun), ["RUNNING", "REPORTING"]);
});

test("what a stop did is read from the run before and after it", () => {
  const result = (before, after, reported) => stopResult({ before, after, reported });
  // A run that waits ends at once.
  assert.equal(result(moment("QUEUED"), moment("CANCELLED", ORDER), true), "cancelled");
  assert.equal(result(moment("PENDING_VERIFICATION"), moment("CANCELLED", ORDER), true), "cancelled");
  // A run that is being worked on gets an order and stays open until the worker obeys.
  assert.equal(result(moment("RUNNING"), moment("RUNNING", ORDER), true), "stop-requested");
  assert.equal(result(moment("REPORTING"), moment("REPORTING", ORDER), true), "stop-requested");
  // Nobody held it any more, or the worker obeyed at once: it is over in the same moment.
  assert.equal(result(moment("RUNNING"), moment("CANCELLED", ORDER), true), "ended");
  // An order was there already.
  assert.equal(result(moment("RUNNING", ORDER), moment("RUNNING", ORDER), true), "already-requested");
  // Nothing to stop.
  assert.equal(result(moment("COMPLETE"), moment("COMPLETE"), false), "not-active");
  assert.equal(result(moment("CANCELLED"), moment("CANCELLED"), true), "not-active", "a finished run is never counted as stopped");
  assert.equal(result(moment("RUNNING"), moment("COMPLETE"), false), "not-active", "it finished by itself before the order arrived");
  assert.equal(result(null, null, false), "missing");
  assert.equal(result(moment("RUNNING"), null, true), "missing", "the run was removed in between");
  // The switch did not report the run and it is still open: nobody may read that as stopped.
  assert.equal(result(moment("RUNNING"), moment("RUNNING"), false), "not-stopped");
  assert.equal(result(moment("QUEUED"), moment("QUEUED"), false), "not-stopped");
});

test("who pays after a stop follows contract D9", () => {
  // A run that had not started costs nothing, whatever is on file.
  assert.equal(chargeCase("cancelled", false), "none");
  assert.equal(chargeCase("cancelled", true), "none");
  // A run that was being worked on: the work done is charged, unless no valid authorization is on file.
  assert.equal(chargeCase("stop-requested", true), "waived");
  assert.equal(chargeCase("stop-requested", false), "metered");
  assert.equal(chargeCase("ended", true), "waived");
  assert.equal(chargeCase("ended", false), "metered");
  // The order that is on the run decides. An earlier order that waived the charge stays in force.
  assert.equal(chargeCase("stop-requested", false, true), "waived-earlier");
  assert.equal(chargeCase("already-requested", false, true), "waived-earlier");
  assert.equal(chargeCase("already-requested", true, true), "waived");
  assert.equal(chargeCase("already-requested", false, false), "metered");
  assert.equal(chargeCase("stop-requested", true, false), "metered", "what the run says wins over what we asked for");
  // An order that was there already, and we cannot read it: say nothing about money.
  assert.equal(chargeCase("already-requested", true), null);
  // Nothing happened, so nothing is said about money.
  for (const result of ["not-active", "not-stopped", "missing"]) {
    assert.equal(chargeCase(result, true), null, result);
    assert.equal(chargeCase(result, false, true), null, result);
  }
  assert.deepEqual([...CHARGE_CASES].sort(), Object.keys(CHARGE_TEXT).sort(), "every case has its sentence");
});

test("every stop result has a sentence staff can put in a reply", () => {
  const results = ["cancelled", "ended", "stop-requested", "already-requested", "not-active", "not-stopped", "missing"];
  assert.deepEqual(Object.keys(STOP_RESULT_TEXT).sort(), [...results].sort());
  for (const text of [...Object.values(STOP_RESULT_TEXT), ...Object.values(CHARGE_TEXT)]) {
    assert.match(text, /^[A-Z].*\.$/, text);
    assert.ok(!text.includes("—"), "no em dash");
  }
  assert.match(STOP_RESULT_TEXT["stop-requested"], /ten minutes/);
  assert.match(CHARGE_TEXT.waived, /No valid authorization is on file/);
  assert.match(CHARGE_TEXT.metered, /work done until the stop is charged/);
});

test("the line for the ticket names the time, the run, what happened and who pays", () => {
  const when = at("2026-12-02T10:30:45.000Z");
  assert.equal(
    stopLine({ when, runId: "run-1", host: "shop.example.com", result: "stop-requested", charge: "waived" }),
    "2026-12-02 10:30 UTC: stop for run run-1 (shop.example.com). The worker is told to stop. It has ten minutes, then the portal ends the run itself. No valid authorization is on file for it, so the customer is not charged.",
  );
  assert.equal(
    stopLine({ when, runId: "run-2", host: "shop.example.com", result: "cancelled", charge: "none" }),
    "2026-12-02 10:30 UTC: stop for run run-2 (shop.example.com). The run was waiting and is cancelled. It had not started, so it costs the customer nothing.",
  );
  assert.equal(stopLine({ when, runId: "run-3", host: null, result: "missing", charge: null }), "2026-12-02 10:30 UTC: stop for run run-3. The run no longer exists.");
  assert.match(stopLine({ when, runId: "run-4", host: "a.example.com", result: "ended", charge: "metered" }), /has ended already\. Its authorization is on file/);
});
