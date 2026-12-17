// The shared demo account (https://hackmywebsite.ai/demo) in the running app: its visitors see the portal, what they
// send is refused, they do not sign each other out, and the report opens for them only. That no form or route
// forgets the demo account is held by tests/unit/demo-account.test.mjs.
//
// The demo password is not in this repository, so these tests sign in to the account through the fast lane
// (Client.loginAs). The report on the server is not in it either: they put a made-up one in its place.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { createCustomer, createVerifiedDomain, uniqueEmail, uniqueHost } from "../support/factories.mjs";
import { Client, waitForApp } from "../support/http.mjs";
import { runJob } from "../support/jobs.mjs";
import { queueEmail } from "../support/mail-area.mjs";
import { expectNoMail } from "../support/mail.mjs";

const DEMO_EMAIL = "demo@hackmywebsite.ai";
const READ_ONLY = /\/dashboard\?demo=readonly$/;
const MARKER = "made-up demo report";
const FINDING = "Made-up finding of the demo test";
const report = path.join(TEST.reportStorageDir, "demo", "report.html");
const runs = [];
let kept = null;

before(async () => {
  await waitForApp();
  kept = fs.existsSync(report) ? fs.readFileSync(report) : null;
  fs.mkdirSync(path.dirname(report), { recursive: true });
  fs.writeFileSync(report, `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Demo</title></head><body><h1>${MARKER}</h1></body></html>`);
});

after(async () => {
  if (kept) fs.writeFileSync(report, kept);
  else fs.rmSync(report, { force: true });
  await prisma.run.deleteMany({ where: { id: { in: runs } } });
  await disconnect();
});

async function demoVisitor() {
  const client = new Client();
  await client.loginAs(DEMO_EMAIL);
  return client;
}

async function customer() {
  const client = new Client();
  await client.loginAs((await createCustomer()).user.email);
  return client;
}

/** A finished test of this account that ended 100 days ago, with one finding and one progress update. */
async function oldTest(userId) {
  const domain = await createVerifiedDomain(userId, uniqueHost("demo"));
  const finishedAt = new Date(Date.now() - 100 * 24 * 60 * 60 * 1000);
  const findings = [{ title: FINDING, severity: "high", status: "confirmed", endpoint: "/admin" }];
  const run = await prisma.run.create({
    data: {
      userId, domainId: domain.id, url: `https://${domain.hostname}/`, host: domain.hostname, mode: "PENTEST", tier: "PENTEST", status: "COMPLETE",
      customerBudgetCents: 99_000, internalCapCents: 0, chargedCents: 99_000, startedAt: finishedAt, finishedAt, findings,
      briefings: { create: { seq: 1, thresholdPct: 33, status: "SENT", title: "Progress update 1 of 2", summary: "1 finding so far at 33% of the budget.", findings } },
    },
  });
  runs.push(run.id);
  return run.id;
}

/** One request, without following it. */
async function hop(client, to, init) {
  const response = await client.fetch(to, init);
  return { status: response.status, location: response.headers.get("location") || "", headers: response.headers, body: await response.text() };
}

test("a demo visitor sees every page of the portal, with the line that nothing can be changed", async () => {
  const visitor = await demoVisitor();
  for (const page of ["/dashboard", "/assessments", "/assessments/new", "/domains", "/wallet", "/report-key", "/notifications", "/account"]) {
    const response = await visitor.get(page);
    assert.equal(response.status, 200, page);
    const html = await response.text();
    assert.ok(html.includes('data-demo-banner="demo"'), `${page} has the line`);
    assert.ok(html.includes('href="/demo/report"'), `${page} has the way to the report`);
  }
  assert.ok((await (await visitor.get("/dashboard?demo=readonly")).text()).includes('data-demo-banner="refused"'), "after a refused form the line says why");
  assert.ok(!(await (await (await customer()).get("/dashboard")).text()).includes("data-demo-banner"), "a customer has no such line");
});

test("what a demo visitor sends is refused, and nothing is written", async () => {
  const visitor = await demoVisitor();
  const { id } = await prisma.user.findUniqueOrThrow({ where: { email: DEMO_EMAIL } });
  const rows = async () => ({
    domains: await prisma.domain.count({ where: { userId: id } }),
    payments: await prisma.payment.count({ where: { userId: id } }),
    orders: await prisma.testOrder.count({ where: { userId: id } }),
    keys: await prisma.userKey.count({ where: { userId: id } }),
    mails: await prisma.emailOutbox.count({ where: { userId: id } }),
    account: await prisma.user.findUnique({ where: { id }, select: { email: true, name: true, locale: true } }),
  });
  const before = await rows();
  for (const [page, form, fields] of [
    ["/wallet", 'name="amountCents"', {}],
    ["/wallet", 'name="amountEur"', { amountEur: "50" }],
    ["/domains?add=1", 'name="hostname"', { hostname: uniqueHost("demo") }],
    ["/account", 'name="newEmail"', { newEmail: uniqueEmail("demo") }],
    ["/account", "data-delete-account", { confirm: DEMO_EMAIL }],
  ]) {
    const { status, location } = await visitor.submitActionForm(page, form, fields);
    assert.equal(status, 303, `${page} ${form}`);
    assert.match(location, READ_ONLY, `${page} ${form}`);
  }
  assert.equal((await visitor.postJson("/api/report-key", {})).status, 403);
  // The route that hands a sealed report to the new-test form says no before it reads the domain or the code
  // (a customer who sends nothing gets 400 there).
  assert.equal((await visitor.postJson("/api/assessments/report-context", {})).status, 403);
  assert.deepEqual(await rows(), before);
});

test("a demo visitor who signs out leaves the others signed in", async () => {
  const [leaves, stays] = [await demoVisitor(), await demoVisitor()];
  await leaves.submitActionForm("/dashboard", (form) => form.includes("logout"));
  assert.equal((await hop(leaves, "/dashboard")).status, 307, "the one who left is out");
  assert.equal((await stays.session())?.user?.email, DEMO_EMAIL, "the other is still in");
  assert.equal((await stays.get("/dashboard")).status, 200);
});

test("the report opens for demo visitors only, and cannot reach the portal", async () => {
  for (const [who, client] of [["a visitor", new Client()], ["a customer", await customer()]]) {
    const refused = await hop(client, "/demo/report");
    assert.equal(refused.status, 303, who);
    assert.match(refused.location, /\/demo$/, who);
    assert.ok(!refused.body.includes(MARKER), who);
  }
  const { status, headers, body } = await hop(await demoVisitor(), "/demo/report");
  assert.equal(status, 200);
  assert.ok(body.includes(MARKER));
  assert.match(body, /<meta http-equiv="Content-Security-Policy"/i, "the policy of a customer's report is in the document");
  const sandbox = headers.get("content-security-policy").split(";").map((part) => part.trim()).find((part) => part.startsWith("sandbox"));
  assert.equal(sandbox, "sandbox allow-scripts allow-modals", "an origin of its own");
  assert.match(headers.get("cache-control"), /no-store/);
  assert.match(headers.get("x-robots-tag"), /noindex/);
});

test("the demo test shows its findings without a delivery code, and keeps them when those of a customer are erased", async () => {
  const visitor = await demoVisitor();
  const { user } = await createCustomer();
  const [demoRun, customerRun] = [await oldTest((await prisma.user.findUniqueOrThrow({ where: { email: DEMO_EMAIL } })).id), await oldTest(user.id)];
  assert.ok((await (await visitor.get(`/assessments/${demoRun}`)).text()).includes(FINDING));
  const result = await runJob("retention");
  assert.equal(result.status, 200);
  const left = async (id) => {
    const run = await prisma.run.findUniqueOrThrow({ where: { id }, select: { findings: true, briefings: { select: { findings: true } } } });
    return [run.findings, ...run.briefings.map((briefing) => briefing.findings)].map((findings) => findings?.length ?? 0);
  };
  assert.deepEqual(await left(customerRun), [0, 0], "the 90 days of a customer's test");
  assert.deepEqual(await left(demoRun), [1, 1], "the demo test stays");
  assert.ok((await (await visitor.get(`/assessments/${demoRun}`)).text()).includes(FINDING));
});

test("a wrong password says so, and the normal sign-in sends the demo address to the demo page", async () => {
  const visitor = new Client();
  const wrong = await visitor.submitActionForm("/demo", "data-demo-sign-in", { username: "demo", password: "not the password" });
  assert.match(wrong.location, /\/demo\?error=wrong$/);
  assert.ok((await (await visitor.get("/demo?error=wrong")).text()).includes('role="alert"'));
  assert.equal((await visitor.session())?.user, undefined, "nobody is signed in");
  const { location } = await visitor.submitActionForm("/login", 'name="email"', { email: DEMO_EMAIL });
  assert.match(location, /\/demo$/);
});

test("nothing is ever mailed to the demo account", async () => {
  const since = Date.now();
  assert.equal((await queueEmail({ kind: "contract_test", to: DEMO_EMAIL, subject: "For nobody", title: "x", paragraphs: ["x"] })).status, "suppressed");
  await expectNoMail({ to: DEMO_EMAIL, since });
});
