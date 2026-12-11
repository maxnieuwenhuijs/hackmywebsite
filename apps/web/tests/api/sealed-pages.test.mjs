// What the delivery page and the "Final report" card on the run page say (Q&A K13 to
// K19, K31): an honest reason for every link that cannot be used, without telling a
// stranger more than the link itself already does, and card copy that matches what the
// portal really does.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { disconnect, prisma } from "../support/db.mjs";
import { createCustomer, uniqueEmail } from "../support/factories.mjs";
import { Client, waitForApp } from "../support/http.mjs";
import { patient, textOf } from "../support/runs.mjs";
import { customerWithReport } from "../support/sealed.mjs";

const openRuns = [];

before(async () => {
  await waitForApp();
});

after(async () => {
  await prisma.run.updateMany({ where: { id: { in: openRuns }, status: "QUEUED" }, data: { status: "CANCELLED", finishedAt: new Date(), error: "Closed by the sealed-pages tests" } });
  await disconnect();
});

const NOT_AVAILABLE = "This delivery link is not available.";
const STILL_STORED = "The sealed report itself is still stored in the account. Its owner can request a new code after signing in.";
const REASONS = {
  unknown: "This link does not lead to a report. It may be incomplete, or the report behind it is no longer offered.",
  replaced: "A newer code was issued for this report, so this code and its link no longer work. The newer code goes by email to the account owner, with a link of its own.",
  locked: `This delivery code was locked after too many wrong codes and no longer works. ${STILL_STORED}`,
  expired: `This delivery code has expired. A code is valid for 48 hours. ${STILL_STORED}`,
  used: `This delivery code has been used 5 times, which is its limit. ${STILL_STORED}`,
};

async function view(client, path) {
  let response = await client.get(path);
  if (response.status >= 500) {
    // A dev server that is compiling another route may fail one render. A page load is safe to repeat.
    await response.arrayBuffer().catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 3000));
    response = await client.get(path);
  }
  const html = await response.text();
  assert.equal(response.status, 200, path);
  return { html, text: textOf(html) };
}

/** The href of the link with this text (icons left out), or null. */
function hrefOf(html, label) {
  for (const match of html.matchAll(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const words = textOf(match[2].replace(/<span[^>]*aria-hidden="true"[^>]*>[\s\S]*?<\/span>/gi, "")).trim();
    if (words === label) return match[1].replaceAll("&amp;", "&");
  }
  return null;
}

/** The part of a delivery page that explains the problem: without the page footer, which has a sign-in link of its own. */
function problemPart(html) {
  const start = html.indexOf("data-delivery-problem=");
  assert.ok(start > 0, "the page has a problem block");
  return html.slice(start, html.indexOf("</main>", start));
}

async function owner(report) {
  const client = patient(new Client());
  await client.loginAs(report.user.email);
  return client;
}

test("a delivery link that cannot be used says why, in its own words, and tells a stranger nothing more than the link already does", async () => {
  const cases = [];
  // A link nobody knows, and the link of a run that has no report (it ended as failed): they read the same.
  cases.push({ state: "unknown", token: randomBytes(32).toString("base64url"), report: null });
  const failed = await customerWithReport({ prefix: "sealed-page-failed" });
  await prisma.run.update({ where: { id: failed.run.id }, data: { status: "FAILED", chargedCents: 0 } });
  cases.push({ state: "unknown", token: failed.token, report: failed });

  const replaced = await customerWithReport({ prefix: "sealed-page-replaced" });
  await prisma.deliveryCode.update({ where: { id: replaced.delivery.id }, data: { lockedAt: new Date() } });
  cases.push({ state: "replaced", token: replaced.token, report: replaced });

  const locked = await customerWithReport({ prefix: "sealed-page-locked" });
  await prisma.deliveryCode.update({ where: { id: locked.delivery.id }, data: { attempts: 10, lockedAt: new Date() } });
  cases.push({ state: "locked", token: locked.token, report: locked });

  const expired = await customerWithReport({ prefix: "sealed-page-expired", expiresAt: new Date(Date.now() - 60_000) });
  cases.push({ state: "expired", token: expired.token, report: expired });

  const used = await customerWithReport({ prefix: "sealed-page-used" });
  await prisma.deliveryCode.update({ where: { id: used.delivery.id }, data: { downloads: 5 } });
  cases.push({ state: "used", token: used.token, report: used });

  for (const { state, token, report } of cases) {
    const label = `${state}${report ? ` (${report.run.status === "FAILED" ? "run without a report" : "code"})` : " (link nobody knows)"}`;
    const page = await view(new Client(), `/delivery/${token}`);
    assert.ok(page.text.includes(NOT_AVAILABLE), `${label}: the heading`);
    assert.match(page.html, new RegExp(`data-delivery-problem="${state}"`), `${label}: the page knows which case it is`);
    assert.ok(page.text.includes(REASONS[state]), `${label}: ${REASONS[state]}`);
    for (const [other, words] of Object.entries(REASONS)) {
      if (other !== state) assert.ok(!page.text.includes(words), `${label} does not also say: ${words}`);
    }
    assert.ok(!page.html.includes("48-hour delivery code"), `${label}: no form to type a code into`);
    // A tab that was still open sends the code all the same: the answer names the same case.
    const late = await new Client().fetch(`/api/delivery/${token}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: "WRNG-CODE-0001" }) });
    assert.equal((await late.json()).reason, state, `${label}: the answer to a code`);
    assert.ok(!page.text.includes("The code may have expired, reached its download limit or been locked"), `${label}: not the old catch-all text`);
    if (report) {
      // What a stranger with the link must not learn here: the tested site, the run, the owner.
      assert.ok(!page.html.includes(report.domain.hostname), `${label}: the tested site is not named`);
      assert.ok(!page.html.includes(report.run.id), `${label}: the run is not named`);
      assert.ok(!page.html.includes(report.user.email), `${label}: the owner is not named`);
    }
    // The way on for a visitor: signing in. Only a link that may still lead to a report talks about a new code.
    const block = problemPart(page.html);
    if (state === "unknown") {
      assert.equal(hrefOf(block, "Sign in"), "/login", `${label}: sign in`);
      assert.equal(hrefOf(block, "Sign in to reissue"), null, `${label}: nothing to reissue is promised`);
    } else {
      assert.equal(hrefOf(block, "Sign in to reissue"), "/login", `${label}: sign in to reissue`);
    }

    if (!report) continue;
    // The signed-in owner is sent to the run page, where the card says what is possible.
    const asOwner = await view(await owner(report), `/delivery/${token}`);
    assert.ok(asOwner.text.includes(REASONS[state]), `${label} for the owner: ${REASONS[state]}`);
    const ownerBlock = problemPart(asOwner.html);
    if (state === "unknown") {
      assert.equal(hrefOf(ownerBlock, "Open the run page"), `/assessments/${report.run.id}`, `${label}: the owner reads on the run page why there is no report`);
      assert.equal(hrefOf(ownerBlock, "Request a new code"), null);
    } else {
      assert.equal(hrefOf(ownerBlock, "Request a new code"), `/assessments/${report.run.id}`, `${label}: the owner requests a new code on the run page`);
    }
  }
});

test("an open link says what a download is: one fetch of the encrypted file with the code", async () => {
  const report = await customerWithReport({ prefix: "sealed-page-open" });
  const page = await view(new Client(), `/delivery/${report.token}`);
  assert.ok(page.text.includes("Open your report."));
  assert.ok(page.text.includes(`The report for ${report.domain.hostname} is sealed to your report key.`));
  assert.ok(!page.text.includes("end to end"), "no promise of end-to-end encryption: the scanner writes the report before it is sealed");
  assert.match(page.text, /5 downloads left\. A download is one fetch of the encrypted file with this code\. Saving or printing the opened report does not count\./);
});

test("the final report card: a code that is gone, a mail that came back, and a run without a report each get a true sentence", async () => {
  // No code at the moment (old codes can be purged): not "never issued".
  const noCode = await customerWithReport({ prefix: "sealed-card-nocode" });
  await prisma.deliveryCode.deleteMany({ where: { bundleId: noCode.bundle.id } });
  const client = await owner(noCode);
  let card = await view(client, `/assessments/${noCode.run.id}`);
  assert.match(card.html, /data-final-report-card="no-code"/);
  assert.ok(card.text.includes("The report is sealed to your report key. The portal stores the sealed file only and cannot open it."));
  assert.ok(card.text.includes("There is no delivery code for this report at the moment. The sealed report itself is stored. Request a code below."));
  assert.ok(!card.text.includes("No delivery code has been issued for this report yet."));
  assert.ok(card.text.includes("Email me a new code"));

  // An active code: what a download is, next to how many are left.
  const active = await customerWithReport({ prefix: "sealed-card-active" });
  const activeClient = await owner(active);
  card = await view(activeClient, `/assessments/${active.run.id}`);
  assert.match(card.html, /data-final-report-card="active"/);
  assert.match(card.text, /5 of 5 downloads left\. A download is one fetch of the encrypted file with the code\./);

  // The mail with the code came back, or the address is on the do-not-mail list: the address cannot be changed in the portal, so support is the way.
  for (const [status, sentence] of [
    ["bounced", "but came back undelivered. Contact support: the address of an account cannot be changed in the portal."],
    ["suppressed", "earlier mail to this address bounced or was refused. Contact support."],
  ]) {
    await prisma.emailOutbox.create({
      data: {
        userId: active.user.id,
        kind: "report_ready",
        toAddress: active.user.email,
        subject: `Sealed report ready for ${active.domain.hostname}`,
        html: "",
        text: "[removed after sending]",
        status,
        dedupeKey: `delivery:${active.bundle.id}`,
      },
    });
    card = await view(activeClient, `/assessments/${active.run.id}`);
    assert.match(card.html, new RegExp(`data-mail-status="${status}"`), status);
    assert.ok(card.text.includes(sentence), `${status}: ${sentence}`);
    assert.ok(!card.text.includes("Check the address of your account"), `${status}: no advice that cannot be followed`);
    // The portal shell shows the account address anyway; the card itself names it masked.
    const cardPart = card.html.slice(card.html.indexOf("data-final-report-card="), card.html.indexOf("Sealed to key"));
    assert.ok(cardPart.includes(`${active.user.email.slice(0, 1)}***@e2e.test`), `${status}: the address is masked`);
    assert.ok(!cardPart.includes(active.user.email), `${status}: and not shown in full`);
  }
  // The arranged outbox rows were never real mail: take them away again.
  await prisma.emailOutbox.deleteMany({ where: { dedupeKey: `delivery:${active.bundle.id}`, status: { in: ["bounced", "suppressed"] } } });

  // A run that ended without a report.
  await prisma.run.update({ where: { id: noCode.run.id }, data: { status: "FAILED", chargedCents: 0 } });
  card = await view(client, `/assessments/${noCode.run.id}`);
  assert.match(card.html, /data-final-report-card="no-report"/);
  assert.ok(
    card.text.includes(
      "This run ended without a report. A report is released only for a run that ends with a complete or partial result, so there is nothing to open and no code to request.",
    ),
  );
});

test("the final report card of a run that cannot start for want of a report key says so, and not that the key is needed at the end", async () => {
  const customer = await createCustomer({ email: uniqueEmail("sealed-card-nokey"), verifiedDomain: true, balanceCents: 5000 });
  const run = await prisma.run.create({
    data: {
      userId: customer.user.id,
      domainId: customer.domain.id,
      url: `https://${customer.domain.hostname}/`,
      host: customer.domain.hostname,
      tier: "RECON",
      mode: "RECON",
      engine: "SWARM",
      status: "QUEUED",
      customerBudgetCents: 5000,
      internalCapCents: 400,
    },
  });
  openRuns.push(run.id);
  const client = patient(new Client());
  await client.loginAs(customer.user.email);
  const card = await view(client, `/assessments/${run.id}`);
  assert.match(card.html, /data-final-report-card="open"/);
  assert.ok(card.text.includes("Report key missing"));
  assert.ok(
    card.text.includes(
      "This run cannot start: its report has to be sealed to your report key, and this account has none. Set a report passphrase and the run starts by itself. Without one it is cancelled after 7 days, at no charge.",
    ),
  );
  assert.ok(!card.text.includes("before the run finishes"));
  assert.equal(hrefOf(card.html, "Set report passphrase"), "/report-key");
  await prisma.run.update({ where: { id: run.id }, data: { status: "CANCELLED", finishedAt: new Date(), error: "Closed by the sealed-pages tests" } });
});
