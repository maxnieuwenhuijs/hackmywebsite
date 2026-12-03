// Scenario S2 of docs/SIMULATION-OPEN-DECISIONS.md (D3, D11): every run keeps a request log.
//
// The worker writes one JSONL row per outbound request, {ts, method, scheme, host, path, status,
// bytes, ms, ua, runId}, through its logging HTTP helper (worker/request-log.mjs), which the scan
// adapter must use for its requests. No bodies, cookies or authorization headers. At the end the
// worker uploads the log with the report; the portal keeps a summary on the run and the full log
// for staff and the abuse desk only, who export it as CSV from the abuse ticket. The full log goes
// after 90 days (the retention job), the summary stays.
//
// The real scanner is not connected (S1) and the mock adapter sends no traffic, so this test drives
// the helper itself against the fake HTTPS site of the stack. The helper's transport is passed in:
// here it connects to the fake site on 127.0.0.1 and trusts its throwaway authority.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { createRequestLog, REQUEST_LOG_FIELDS } from "../../../../worker/request-log.mjs";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { uniqueHost } from "../support/factories.mjs";
import { waitForApp } from "../support/http.mjs";
import { runJob } from "../support/jobs.mjs";
import {
  adminClient,
  claimRun,
  closeRuns,
  createWorker,
  drainQueue,
  mustQueue,
  removeWorker,
  runCustomer,
  seededWorker,
  textOf,
  uploadReport,
} from "../support/runs.mjs";
import { VERIFY_PORTS, VERIFY_URLS } from "../support/verify-stack.mjs";

const ASSIGNED = "203.0.113.10";
const USER_AGENT = `hmw-request-log-test/1.0 (+https://hackmywebsite.test/abuse; ${randomBytes(3).toString("hex")})`;
/** Sent as a cookie, an authorization header, a body and a query string. It must never be stored. */
const SECRET = `do-not-store-${randomBytes(6).toString("hex")}`;
const DAY = 24 * 60 * 60 * 1000;
const CSV_COLUMNS = [...REQUEST_LOG_FIELDS, "attempt", "sourceIp"];

const worker = seededWorker();
const created = [];
const ticketIds = [];
const extraWorkers = [];
const leftovers = [];
const host = uniqueHost("reqlog");
let scratch;
let state = null;

before(async () => {
  await waitForApp();
  scratch = await fs.mkdtemp(path.join(os.tmpdir(), "hmw-request-log-"));
});

after(async () => {
  await closeRuns(created);
  for (const extra of extraWorkers) await removeWorker(extra);
  const tickets = await prisma.abuseTicket.findMany({ where: { id: { in: ticketIds } }, select: { id: true, reference: true } });
  await prisma.auditLog.deleteMany({ where: { target: { in: tickets.map((ticket) => `abuse:${ticket.reference}`) } } });
  await prisma.abuseTicket.deleteMany({ where: { id: { in: ticketIds } } });
  await fetch(`${VERIFY_URLS.siteControl}/__site?host=${encodeURIComponent(host)}`, { method: "DELETE" }).catch(() => undefined);
  for (const file of leftovers) await fs.unlink(file).catch(() => undefined);
  if (scratch) await fs.rm(scratch, { recursive: true, force: true }).catch(() => undefined);
  await disconnect();
});

async function site(method, pathname, body) {
  const response = await fetch(`${VERIFY_URLS.siteControl}${pathname}`, {
    method,
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  return response.json();
}

/**
 * A fetch for the helper that reaches the fake site: every host is the fake site on 127.0.0.1,
 * the TLS name is the URL's host and the site's own authority is trusted. It sends exactly the
 * method, headers and body the helper gives it.
 */
function fakeSiteFetch(ca) {
  return (input, init = {}) =>
    new Promise((resolve, reject) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      const headers = {};
      new Headers(init.headers || {}).forEach((value, name) => {
        headers[name] = value;
      });
      const request = https.request(
        { host: "127.0.0.1", port: VERIFY_PORTS.site, servername: url.hostname, ca, method: init.method || "GET", path: `${url.pathname}${url.search}`, headers: { ...headers, host: url.host } },
        (response) => {
          const chunks = [];
          response.on("data", (chunk) => chunks.push(chunk));
          response.on("error", reject);
          response.on("end", () => {
            const answerHeaders = new Headers();
            for (const [name, value] of Object.entries(response.headers)) {
              for (const one of [value].flat()) if (typeof one === "string") answerHeaders.append(name, one);
            }
            const empty = [101, 204, 205, 304].includes(response.statusCode);
            resolve(new Response(empty ? null : Buffer.concat(chunks), { status: response.statusCode, headers: answerHeaders }));
          });
        },
      );
      request.on("error", reject);
      if (init.body !== undefined && init.body !== null) request.write(init.body);
      request.end();
    });
}

/** RFC 4180 lines, enough for the export (quoted cells with commas, quotes and line breaks). */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        cell += '"';
        index++;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n") {
      row.push(cell.replace(/\r$/, ""));
      rows.push(row);
      row = [];
      cell = "";
    } else cell += char;
  }
  if (cell || row.length) rows.push([...row, cell]);
  return rows;
}

const jsonl = (text) => text.split("\n").filter(Boolean).map((line) => JSON.parse(line));

test("12 requests through the worker's logging helper give 12 JSONL rows with the exact user agent and no bodies or headers, and the portal keeps a summary", async () => {
  // The target: ten pages and a login form on the fake site. /missing is not there: a 404.
  for (let n = 1; n <= 10; n++) await site("PUT", "/__site", { host, path: `/page-${n}`, body: `page ${n}` });
  await site("PUT", "/__site", { host, path: "/login", body: "welcome" });
  const ca = await (await fetch(`${VERIFY_URLS.siteControl}/__ca`)).text();

  await drainQueue();
  const customer = await runCustomer({ prefix: "reqlog" });
  const runId = await mustQueue(customer.client, { domainId: customer.domain.id });
  created.push(runId);
  await drainQueue({ keepRunIds: [runId] });
  const claimed = await worker.call("POST", "/api/worker/claim", { scannerUserAgent: USER_AGENT });
  assert.equal(claimed.body.run?.id, runId);
  const claim = claimed.body;
  assert.equal((await worker.heartbeat(runId, { version: "request-log-test" })).status, 200);

  // The scan adapter's traffic, through the helper. Whatever the adapter puts in the headers, the
  // scanner's user agent is the one that goes out.
  const file = path.join(scratch, "requests.jsonl");
  const log = createRequestLog({ runId, userAgent: USER_AGENT, file, fetchImpl: fakeSiteFetch(ca) });
  const base = `https://${host}:${VERIFY_PORTS.site}`;
  for (let n = 1; n <= 10; n++) {
    const response = await log.fetch(`${base}/page-${n}${n === 3 ? `?token=${SECRET}` : ""}`, {
      headers: { cookie: `session=${SECRET}`, authorization: `Bearer ${SECRET}` },
    });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), `page ${n}`, "the adapter still reads the answer");
  }
  const login = await log.fetch(`${base}/login`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": "something-else/1.0", cookie: `session=${SECRET}` },
    body: `user=admin&password=${SECRET}`,
  });
  assert.equal(login.status, 200);
  const missing = await log.fetch(`${base}/missing`);
  assert.equal(missing.status, 404);
  await log.flush();
  assert.equal(log.count, 12);

  // What the target saw: 12 requests, every one with exactly the configured user agent.
  const seen = (await site("GET", `/__requests?host=${encodeURIComponent(host)}`)).requests;
  assert.equal(seen.length, 12, "the fake site received 12 requests");
  assert.deepEqual([...new Set(seen.map((request) => request.userAgent))], [USER_AGENT]);

  // What the worker wrote: 12 rows, the ten fields and nothing else.
  const written = await fs.readFile(file, "utf8");
  const rows = jsonl(written);
  assert.equal(rows.length, 12, "12 JSONL rows");
  for (const row of rows) {
    assert.deepEqual(Object.keys(row), REQUEST_LOG_FIELDS, "exactly the ten fields, in order");
    assert.equal(row.ua, USER_AGENT);
    assert.equal(row.runId, runId);
    assert.equal(row.scheme, "https");
    assert.equal(row.host, `${host}:${VERIFY_PORTS.site}`);
    assert.ok(!Number.isNaN(Date.parse(row.ts)));
    assert.ok(Number.isInteger(row.ms) && row.ms >= 0);
  }
  assert.deepEqual(rows.map((row) => row.status).filter((status) => status === 200).length, 11);
  assert.deepEqual(rows.find((row) => row.path === "/missing").status, 404);
  assert.equal(rows.find((row) => row.path === "/login").method, "POST");
  assert.ok(rows.some((row) => row.path === "/page-3"), "the path without its query string");
  assert.ok(!written.includes(SECRET), "no body, cookie, authorization header or query string in the log");
  assert.ok(!/cookie|authorization|"body"|"headers"/i.test(written));

  // The upload. A careless adapter might add more to a row: the portal keeps the ten fields only.
  const tampered = rows.map((row) => JSON.stringify({ ...row, body: SECRET, headers: { cookie: SECRET }, cookie: SECRET, authorization: `Bearer ${SECRET}` })).join("\n");
  const refusals = [
    [{ format: "jsonl", jsonl: `${JSON.stringify({ ...rows[0], runId: "another-run" })}\n` }, "a row of another run"],
    [{ format: "jsonl", jsonl: `${JSON.stringify(rows[0])}\nnot json\n` }, "a line that is not JSON"],
    [{ format: "jsonl", jsonl: `${JSON.stringify({ ...rows[0], status: "200" })}\n` }, "a status that is not a number"],
    [{ format: "jsonl" }, "no log"],
  ];
  for (const [body, what] of refusals) {
    const refused = await worker.call("POST", `/api/worker/runs/${runId}/request-log`, body);
    assert.equal(refused.status, 400, what);
    assert.equal(refused.body.error, "invalid_request_log", what);
  }
  const stranger = await createWorker({ egressIp: "203.0.113.5" });
  extraWorkers.push(stranger);
  assert.equal((await stranger.call("POST", `/api/worker/runs/${runId}/request-log`, { format: "jsonl", jsonl: written })).status, 404, "only the worker that holds the run");

  const uploaded = await worker.call("POST", `/api/worker/runs/${runId}/request-log`, { format: "jsonl", jsonl: tampered });
  assert.equal(uploaded.status, 200, JSON.stringify(uploaded.body));
  assert.equal(uploaded.body.rows, 12);
  const summary = uploaded.body.summary;
  assert.equal(summary.requests, 12);
  assert.equal(summary.hosts, 1);
  assert.equal(summary.status2xx, 11);
  assert.equal(summary.status3xx, 0);
  assert.equal(summary.status4xx, 1);
  assert.equal(summary.status5xx, 0);
  assert.equal(summary.bytes, rows.reduce((sum, row) => sum + row.bytes, 0));
  assert.equal(summary.firstAt, rows[0].ts);
  assert.equal(summary.lastAt, rows[11].ts);
  assert.equal(summary.sourceIp, ASSIGNED, "the measured source address");
  const repeat = await worker.call("POST", `/api/worker/runs/${runId}/request-log`, { format: "jsonl", jsonl: tampered });
  assert.equal(repeat.status, 200, "the same log again answers the same");
  assert.equal(repeat.body.summary.requests, 12);
  const other = await worker.call("POST", `/api/worker/runs/${runId}/request-log`, { format: "jsonl", jsonl: rows.slice(0, 3).map((row) => JSON.stringify(row)).join("\n") });
  assert.equal(other.status, 409, "a different log for the same attempt is refused");
  assert.equal(other.body.error, "request_log_exists");

  // With the report artifacts: the sealed report, then the completion.
  assert.equal((await uploadReport(worker, runId, claim.reportKey)).status, 200);
  const done = await worker.complete(runId, { status: "COMPLETE", internalCostCents: 100, coverage: { complete: false }, findings: [] });
  assert.equal(done.status, 200);
  assert.equal(done.body.status, "COMPLETE");

  const run = await prisma.run.findUniqueOrThrow({ where: { id: runId } });
  assert.equal(run.requestLogSummary.requests, 12, "the summary is on the run");
  assert.ok(run.requestLogAt, "with the moment of the upload");
  assert.ok(!JSON.stringify(run.requestLogSummary).includes(SECRET));
  const stored = path.join(TEST.reportStorageDir, "request-logs", run.requestLogSummary.attempts[0].file);
  const storedText = await fs.readFile(stored, "utf8");
  const storedRows = jsonl(storedText);
  assert.equal(storedRows.length, 12, "the full log is kept on disk");
  for (const row of storedRows) assert.deepEqual(Object.keys(row), REQUEST_LOG_FIELDS, "the stored rows hold the ten fields only");
  assert.ok(!storedText.includes(SECRET), "no body or header was stored");

  state = { runId, customer, stored, ticketId: null };
});

test("staff export the summary and the 12 rows as CSV from the abuse ticket; the customer cannot", async () => {
  assert.ok(state, "needs the run of the first test");
  const { runId, customer } = state;
  // Arranged like a notice about this run's traffic that the desk has already linked.
  const ticket = await prisma.abuseTicket.create({
    data: {
      reference: `AB-RL-${randomBytes(3).toString("hex")}`.toUpperCase(),
      receivedAt: new Date(),
      channel: "email",
      sender: "soc@reporter.e2e.test",
      deadlineAt: new Date(Date.now() + DAY),
      sourceIp: ASSIGNED,
      target: customer.domain.hostname,
      runId,
      userId: customer.user.id,
      nature: "scan",
      createdBy: "admin:fixture",
    },
  });
  ticketIds.push(ticket.id);
  state.ticketId = ticket.id;

  const admin = await adminClient();
  const csv = await admin.fetch(`/admin/abuse/${ticket.id}/request-log`);
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get("content-type") || "", /^text\/csv/);
  assert.match(csv.headers.get("content-disposition") || "", /attachment; filename="request-log-/);
  assert.equal(csv.headers.get("x-request-log"), "stored");
  const csvText = await csv.text();
  const table = parseCsv(csvText);
  assert.deepEqual(table[0], CSV_COLUMNS);
  const body = table.slice(1);
  assert.equal(body.length, 12, "the CSV export has 12 rows");
  const column = (name) => CSV_COLUMNS.indexOf(name);
  for (const row of body) {
    assert.equal(row[column("ua")], USER_AGENT, "the exact user agent on every row");
    assert.equal(row[column("runId")], runId);
    assert.equal(row[column("sourceIp")], ASSIGNED, "with the measured source address");
    assert.equal(row[column("attempt")], "1");
  }
  assert.equal(body.filter((row) => row[column("status")] === "404").length, 1);
  assert.ok(!csvText.includes(SECRET));

  const asJson = await admin.fetch(`/admin/abuse/${ticket.id}/request-log?format=json`);
  assert.equal(asJson.status, 200);
  const exported = await asJson.json();
  assert.equal(exported.runId, runId);
  assert.equal(exported.summary.requests, 12);
  assert.equal(exported.summary.sourceIp, ASSIGNED);
  assert.equal(exported.rows.length, 12);
  assert.equal(exported.state, "stored");

  const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "abuse.ticket.export", target: `abuse:${ticket.reference}`, meta: { path: "$.format", equals: "request-log-csv" } } });
  assert.equal(audit.meta.rows, 12);

  // The ticket shows the summary and the measured address; the ticket's own export carries the summary.
  const page = textOf(await (await admin.get(`/admin/abuse/${ticket.id}`)).text());
  assert.ok(page.includes("Request log"), "the ticket has a request log section");
  assert.ok(page.includes("12 requests"), "with the number of requests");
  assert.ok(page.includes(`Measured source: ${ASSIGNED}`));
  const ticketExport = await (await admin.fetch(`/admin/abuse/${ticket.id}/export`)).json();
  assert.equal(ticketExport.requestLog.summary.requests, 12);
  assert.equal(ticketExport.requestLog.summary.sourceIp, ASSIGNED);

  // The full log is for staff and the abuse desk only. The customer sees the measured address, not the rows.
  assert.equal((await customer.client.fetch(`/admin/abuse/${ticket.id}/request-log`)).status, 404);
  const runPage = textOf(await (await customer.client.get(`/assessments/${runId}`)).text());
  assert.ok(runPage.includes(`Measured source: ${ASSIGNED} (matches the address assigned to this run).`));
  assert.ok(!runPage.includes("/page-3"), "no request rows on the customer's page");
});

test("after 90 days the retention job removes the full log and keeps the summary; a younger log stays", async () => {
  assert.ok(state?.ticketId, "needs the run and the ticket of the tests above");
  const { runId, stored, ticketId } = state;

  // A younger log of another run, arranged on disk with its summary.
  const young = await prisma.run.findUniqueOrThrow({ where: { id: runId }, select: { userId: true, domainId: true, host: true, url: true } });
  const youngRun = await prisma.run.create({
    data: {
      ...young,
      status: "COMPLETE",
      customerBudgetCents: 5000,
      internalCapCents: 400,
      finishedAt: new Date(Date.now() - 10 * DAY),
      requestLogAt: new Date(Date.now() - 10 * DAY),
      requestLogSummary: { version: 1, requests: 1, hosts: 1, attempts: [{ attempt: 1, file: "placeholder" }] },
    },
  });
  created.push(youngRun.id);
  const youngName = `${youngRun.id}-1.jsonl`;
  const youngFile = path.join(TEST.reportStorageDir, "request-logs", youngName);
  leftovers.push(youngFile);
  await fs.writeFile(youngFile, `${JSON.stringify({ ts: new Date().toISOString(), method: "GET", scheme: "https", host, path: "/", status: 200, bytes: 1, ms: 1, ua: USER_AGENT, runId: youngRun.id })}\n`);
  await prisma.run.update({ where: { id: youngRun.id }, data: { requestLogSummary: { version: 1, requests: 1, hosts: 1, attempts: [{ attempt: 1, file: youngName }] } } });

  await prisma.run.update({ where: { id: runId }, data: { requestLogAt: new Date(Date.now() - 91 * DAY) } });
  let answer = null;
  for (let attempt = 0; attempt < 10; attempt++) {
    answer = await runJob("retention");
    if (answer.status !== 409) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  assert.ok(answer.body.result.purgedRequestLogs >= 1, "the job says it removed full logs");

  await assert.rejects(fs.stat(stored), "the full log of the old run is gone from the disk");
  const run = await prisma.run.findUniqueOrThrow({ where: { id: runId } });
  assert.ok(run.requestLogPurgedAt, "the run says when its full log was removed");
  assert.equal(run.requestLogSummary.requests, 12, "the summary stays (two years, D11)");
  assert.ok((await fs.stat(youngFile)).isFile(), "a log younger than 90 days stays");
  assert.equal((await prisma.run.findUniqueOrThrow({ where: { id: youngRun.id } })).requestLogPurgedAt, null);

  const admin = await adminClient();
  const csv = await admin.fetch(`/admin/abuse/${ticketId}/request-log`);
  assert.equal(csv.status, 200);
  assert.equal(csv.headers.get("x-request-log"), "removed");
  assert.deepEqual(parseCsv(await csv.text()), [CSV_COLUMNS], "only the header row: the rows are gone");
  const page = textOf(await (await admin.get(`/admin/abuse/${ticketId}`)).text());
  assert.ok(page.includes("12 requests"), "the summary is still shown");
  assert.ok(/removed/i.test(page) && page.includes("90 days"), "and the ticket says the full log was removed after 90 days");
});
