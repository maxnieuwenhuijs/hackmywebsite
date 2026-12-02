// "Email me a new code" (contract D20) and no raw secret at rest (D22).
// The owner asks for a new code on the run page. The old code dies, the new one is
// mailed, and neither the link token nor the code is left in any table afterwards.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { Client, waitForApp } from "../support/http.mjs";
import { expectNoMail, inbox, waitForMail } from "../support/mail.mjs";
import {
  captureForm,
  codeHmac,
  customerWithReport,
  deliveryMail,
  derivedToken,
  latestDelivery,
  postForm,
  sha256Hex,
  tablesHolding,
  unlock,
  visitor,
} from "../support/sealed.mjs";

before(async () => {
  await waitForApp();
});

after(async () => {
  await disconnect();
});

const reissueForm = (form) => form.includes('name="runId"') && form.includes("Email me a new code");

/**
 * Click "Email me a new code" on the run page, as a browser without JavaScript would.
 * The form is read off the page first and then posted, so a page that fails to load
 * (the dev server sometimes fails one render while another route compiles) is loaded
 * again. The post itself is never repeated.
 */
async function requestNewCode(client, runId) {
  return postForm(client, await captureForm(client, `/assessments/${runId}`, reissueForm));
}

test("a new code is mailed to the owner, the old code stops working, and nothing secret stays behind", async () => {
  const report = await customerWithReport();
  const owner = new Client();
  await owner.loginAs(report.user.email);

  const since = Date.now();
  const result = await requestNewCode(owner, report.run.id);
  assert.equal(result.status, 303);
  assert.match(result.location, new RegExp(`/assessments/${report.run.id}\\?reissued=1$`));

  const message = await waitForMail({ to: report.user.email, subject: "New delivery code", since });
  assert.equal(message.subject, `New delivery code for ${report.domain.hostname}`);
  const fresh = deliveryMail(message);
  assert.match(fresh.code, /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/, "a Crockford code");
  assert.match(fresh.link, new RegExp(`^${TEST.appUrl}/delivery/[A-Za-z0-9_-]{43}$`));
  assert.ok(!fresh.link.includes(fresh.code), "the code is not part of the link");
  const body = `${message.subject}\n${message.text}\n${message.html}`;
  assert.match(message.text, /until \d{1,2} \w+ \d{4}, \d{2}:\d{2} UTC/, "the mail says when the code stops working");
  assert.match(message.text, /can be used 5 times/);
  assert.match(message.text, /report passphrase/);
  assert.match(message.text, /recovery kit/);
  assert.ok(!body.includes("Fixture finding") && !body.includes(report.plaintext.slice(30, 70)), "no report content in the mail");

  // Only hashes are stored, and the link is derived from the row, not kept anywhere.
  const row = await latestDelivery(report.bundle.id);
  assert.notEqual(row.id, report.delivery.id);
  assert.equal(row.tokenHash, sha256Hex(fresh.token));
  assert.equal(row.codeHmac, codeHmac(fresh.code));
  assert.equal(derivedToken(row.id), fresh.token, "the owner's link can be rebuilt from the row id and the server secret");
  assert.equal(row.expiresAt.getTime() - row.createdAt.getTime() > 47.9 * 3600_000, true);
  assert.equal(row.expiresAt.getTime() - row.createdAt.getTime() < 48.1 * 3600_000, true);
  assert.equal(row.maxDownloads, 5);

  // The old code is dead on its own link, useless on the new one.
  const old = await prisma.deliveryCode.findUnique({ where: { id: report.delivery.id } });
  assert.ok(old.lockedAt, "the old code is locked");
  const onOldLink = await unlock(visitor(), report.token, report.code);
  assert.equal(onOldLink.status, 423);
  const oldCodeOnNewLink = await unlock(visitor(), fresh.token, report.code);
  assert.equal(oldCodeOnNewLink.status, 401);
  const works = await unlock(visitor(), fresh.token, fresh.code);
  assert.equal(works.status, 200);
  assert.equal(works.body.sha256, report.bundle.sha256);

  // D22: the notification leads to the run page, and no table holds the token or the code.
  const notice = await prisma.notification.findFirst({ where: { userId: report.user.id, kind: "report_ready" }, orderBy: { createdAt: "desc" } });
  assert.equal(notice.title, `New delivery code for ${report.domain.hostname}`);
  assert.equal(notice.href, `/assessments/${report.run.id}`);
  assert.deepEqual(await tablesHolding(report.user.id, fresh.token), [], "the link token is in no table");
  assert.deepEqual(await tablesHolding(report.user.id, fresh.code), [], "the code is in no table");

  const mail = await prisma.emailOutbox.findFirst({ where: { userId: report.user.id, kind: "report_ready" }, orderBy: { createdAt: "desc" } });
  assert.equal(mail.status, "sent");
  assert.ok(!mail.text.includes("/delivery/") && !mail.html.includes("/delivery/"), "the stored mail body was scrubbed after sending");

  const audit = await prisma.auditLog.findFirst({ where: { userId: report.user.id, action: "delivery.reissue" } });
  assert.equal(audit.actor, `customer:${report.user.email}`);
  assert.equal(audit.target, `run:${report.run.id}`);
  assert.equal(audit.meta.bundleId, report.bundle.id);

  // One code is one mail and one notification. The notification does not mail a second time.
  await expectNoMail({ to: report.user.email, since: message.at + 1 });
  assert.deepEqual((await inbox({ to: report.user.email, since })).map((mail) => mail.subject), [`New delivery code for ${report.domain.hostname}`]);
  const queued = await prisma.emailOutbox.findMany({ where: { userId: report.user.id, createdAt: { gte: new Date(since - 2_000) } } });
  assert.deepEqual(queued.map((row) => row.kind), ["report_ready"], "exactly one mail was queued, the one with the code");
  const notices = await prisma.notification.findMany({ where: { userId: report.user.id, createdAt: { gte: new Date(since - 2_000) } } });
  assert.deepEqual(notices.map((row) => [row.kind, row.href]), [["report_ready", `/assessments/${report.run.id}`]], "exactly one notification, to the run page");
});

test("at most six new codes per hour: the seventh request changes nothing and sends nothing", async () => {
  const report = await customerWithReport();
  const owner = new Client();
  await owner.loginAs(report.user.email);

  // A tab that still shows the button after the limit is reached.
  const staleTab = await captureForm(owner, `/assessments/${report.run.id}`, reissueForm);

  for (let request = 1; request <= 6; request++) {
    const result = await requestNewCode(owner, report.run.id);
    assert.equal(result.status, 303, `request ${request}`);
    assert.match(result.location, /\?reissued=1$/);
    assert.equal(await prisma.deliveryCode.count({ where: { bundleId: report.bundle.id } }), 1 + request, `request ${request} made a new code`);
  }
  const sixth = await latestDelivery(report.bundle.id);
  assert.equal(sixth.lockedAt, null);
  assert.equal(await prisma.deliveryCode.count({ where: { bundleId: report.bundle.id, lockedAt: null } }), 1, "exactly one working code at any time");

  // The page no longer offers the button, and says why.
  const page = await (await owner.get(`/assessments/${report.run.id}`)).text();
  assert.ok(!page.includes("Email me a new code"), "no button once the limit is reached");
  assert.match(page, /You requested <!-- -->6<!-- --> new codes in the last hour|You requested 6 new codes in the last hour/);

  const since = Date.now();
  const refused = await postForm(owner, staleTab);
  assert.equal(refused.status, 303);
  assert.match(refused.location, new RegExp(`/assessments/${report.run.id}\\?reissue=limited$`), "the stale tab is told that nothing was created");
  assert.equal(await prisma.deliveryCode.count({ where: { bundleId: report.bundle.id } }), 7, "the seventh request made no code");
  const still = await latestDelivery(report.bundle.id);
  assert.equal(still.id, sixth.id);
  assert.equal(still.lockedAt, null, "the working code was not killed by the refused request");
  await expectNoMail({ to: report.user.email, subject: "New delivery code", since });
  assert.equal(await prisma.auditLog.count({ where: { userId: report.user.id, action: "delivery.reissue" } }), 6);
});

test("two requests for a new code at the same moment leave exactly one working code", async () => {
  const report = await customerWithReport();
  const one = new Client();
  const two = new Client();
  await one.loginAs(report.user.email);
  await two.loginAs(report.user.email);
  const results = await Promise.all([requestNewCode(one, report.run.id), requestNewCode(two, report.run.id)]);
  assert.deepEqual(results.map((result) => result.status), [303, 303]);
  const codes = await prisma.deliveryCode.findMany({ where: { bundleId: report.bundle.id }, orderBy: { createdAt: "asc" } });
  assert.equal(codes.length, 3);
  assert.equal(codes.filter((code) => !code.lockedAt).length, 1, "never two working codes, never none");
});

test("a run that is not yours cannot be given a new code", async () => {
  const report = await customerWithReport();
  const other = await customerWithReport();
  const stranger = new Client();
  await stranger.loginAs(other.user.email);
  const page = await stranger.get(`/assessments/${report.run.id}`);
  assert.equal(page.status, 404, "the run page of another customer does not exist for you");

  // The stranger's own form, with the other customer's run id put in its place.
  const own = await captureForm(stranger, `/assessments/${other.run.id}`, reissueForm);
  const forged = { ...own, fields: own.fields.map(([name, value]) => (name === "runId" ? [name, report.run.id] : [name, value])) };
  assert.ok(forged.fields.some(([name, value]) => name === "runId" && value === report.run.id));
  const answer = await postForm(stranger, forged);
  assert.equal(answer.status, 303);
  assert.match(answer.location, new RegExp(`/assessments/${report.run.id}\\?error=report$`));
  assert.equal(await prisma.deliveryCode.count({ where: { bundleId: report.bundle.id } }), 1, "the other customer's code is untouched");
  assert.equal((await prisma.deliveryCode.findUnique({ where: { id: report.delivery.id } })).lockedAt, null);
  assert.equal(await prisma.deliveryCode.count({ where: { bundleId: other.bundle.id } }), 1, "and nothing was issued for the stranger's own run");
});

test("staff can send the owner a new code: past the customer's limit, to the owner only, without seeing code or link", async () => {
  const report = await customerWithReport();
  const owner = new Client();
  await owner.loginAs(report.user.email);
  for (let request = 1; request <= 6; request++) await requestNewCode(owner, report.run.id);
  const before = await latestDelivery(report.bundle.id);
  assert.equal(await prisma.deliveryCode.count({ where: { bundleId: report.bundle.id } }), 7, "the customer has used up the hour");

  // A customer cannot reach the support action at all.
  const customerView = await owner.get(`/admin/customers/${report.user.id}`);
  assert.equal(customerView.status, 404);

  const admin = new Client();
  await admin.loginAs(TEST.adminEmail);
  const since = Date.now();
  const sent = await admin.submitActionForm(
    `/admin/customers/${report.user.id}`,
    (form) => form.includes(`value="${report.run.id}"`) && form.includes('name="confirm"'),
    { confirm: true },
  );
  assert.equal(sent.status, 303);
  assert.match(sent.location, /\?ok=reissue-(sent|pending)&run=/);

  // The code goes to the account address, and only there.
  const message = await waitForMail({ to: report.user.email, subject: "New delivery code", since });
  const fresh = deliveryMail(message);
  const all = await inbox({ subject: `New delivery code for ${report.domain.hostname}`, since });
  assert.deepEqual(all.map((mail) => mail.to), [[report.user.email]], "one mail, to the owner");

  // Staff see neither the code nor the link: not in the answer, not on the page afterwards.
  const adminPage = await (await admin.get(`/admin/customers/${report.user.id}`)).text();
  for (const secret of [fresh.code, fresh.token]) {
    assert.ok(!sent.location.includes(secret) && !adminPage.includes(secret), "no code and no link token for staff");
  }
  assert.deepEqual(await tablesHolding(report.user.id, fresh.token), []);
  assert.deepEqual(await tablesHolding(report.user.id, fresh.code), []);

  // The owner's previous code is dead, the new one works.
  assert.ok((await prisma.deliveryCode.findUnique({ where: { id: before.id } })).lockedAt);
  assert.equal(await prisma.deliveryCode.count({ where: { bundleId: report.bundle.id, lockedAt: null } }), 1);
  assert.equal((await unlock(visitor(), fresh.token, fresh.code)).status, 200);

  const audit = await prisma.auditLog.findFirst({ where: { action: "delivery.reissue.staff", target: `run:${report.run.id}` } });
  assert.equal(audit.actor, `admin:${TEST.adminEmail}`);
  assert.equal(audit.userId, report.user.id);
  assert.deepEqual(Object.keys(audit.meta).sort(), ["bundleId", "mail"]);
});
