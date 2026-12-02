// Signed authorization (D6): the upload, what is stored, the staff review with a
// required note and channel, and the audit trail of every step.

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { uniqueEmail, uniqueHost } from "../support/factories.mjs";
import { Client, waitForApp } from "../support/http.mjs";
import { inbox, waitForMail } from "../support/mail.mjs";
import {
  PDF_BYTES,
  SIGNER,
  addDomain,
  adminAction,
  adminClient,
  dns,
  domainPage,
  networkReady,
  pageText,
  readPublishValue,
  recheckAsStaff,
  signedInCustomer,
  storedDocumentPath,
  uploadAuthorization,
} from "../support/verify.mjs";

const DAY = 24 * 60 * 60 * 1000;

await waitForApp();
const network = await networkReady();
const needsNetwork = () => (network.ready ? false : `skipped: ${network.reason}`);

let admin;

before(async () => {
  admin = await adminClient();
});

after(async () => {
  // Requests this file left waiting would pile up in the staff list of the test database.
  await prisma.domainVerification.updateMany({
    where: { method: "manual", usedAt: null, domain: { hostname: { endsWith: ".e2e.test" } } },
    data: { usedAt: new Date(), lastError: "closed by the test suite" },
  });
  await disconnect();
});

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const domainRow = (id) => prisma.domain.findUniqueOrThrow({ where: { id } });
const requests = (domainId) => prisma.domainVerification.findMany({ where: { domainId, method: "manual" }, orderBy: { createdAt: "asc" } });
const auditRows = (domainId, action) => prisma.auditLog.findMany({ where: { target: `domain:${domainId}`, action }, orderBy: { createdAt: "asc" } });

async function customerWithDomain(prefix = "sig") {
  const customer = await signedInCustomer(uniqueEmail(prefix));
  const host = uniqueHost(prefix);
  const added = await addDomain(customer.client, host);
  assert.equal(added.notice, "added");
  return { ...customer, host, domainId: added.domain };
}

async function customerWithRequest(prefix = "sig") {
  const customer = await customerWithDomain(prefix);
  const uploaded = await uploadAuthorization(customer.client, customer.domainId);
  assert.equal(uploaded.notice, "submitted", JSON.stringify(uploaded));
  const [request] = await requests(customer.domainId);
  return { ...customer, request };
}

const reviewPage = (requestId) => `/admin/verifications?request=${requestId}`;
const approve = (client, requestId, fields) => adminAction(client, reviewPage(requestId), (form) => form.includes('name="channel"'), fields);
const reject = (client, requestId, fields) => adminAction(client, reviewPage(requestId), (form) => form.includes("reject-note"), fields);

// ----------------------------------------------------------------- upload

describe("uploading a signed authorization", () => {
  test("the statement to sign names the host, the account and the domain's reference", async () => {
    const customer = await customerWithDomain();
    const value = await readPublishValue(customer.client, customer.domainId);
    const response = await customer.client.fetch(`/api/domains/${customer.domainId}/letter`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /text\/plain/);
    assert.match(response.headers.get("content-disposition"), /attachment; filename="authorization-/);
    const letter = await response.text();
    assert.ok(letter.includes(`Target: ${customer.host} and www.${customer.host}`));
    assert.ok(letter.includes(customer.email));
    assert.ok(letter.includes(`Reference: ${value}`));

    const stranger = await signedInCustomer(uniqueEmail("sig"));
    assert.equal((await stranger.client.fetch(`/api/domains/${customer.domainId}/letter`)).status, 404, "another account cannot fetch it");
    assert.equal((await new Client().fetch(`/api/domains/${customer.domainId}/letter`)).status, 401);
  });

  test("a complete upload is stored outside the web root with its hash, the signer and who sent it", async () => {
    const customer = await customerWithDomain();
    const since = Date.now();
    const uploaded = await uploadAuthorization(customer.client, customer.domainId);
    assert.equal(uploaded.status, 303);
    assert.equal(uploaded.notice, "submitted");
    assert.equal(uploaded.method, "manual");

    const [request, ...rest] = await requests(customer.domainId);
    assert.equal(rest.length, 0);
    assert.equal(request.usedAt, null, "waiting for review");
    assert.equal(request.ip, customer.client.ip);
    assert.ok(request.userAgent);
    assert.deepEqual(request.evidence.signer, {
      name: SIGNER.signerName,
      title: SIGNER.signerTitle,
      organisation: SIGNER.organisation,
      email: SIGNER.signerEmail,
      phone: SIGNER.signerPhone,
    });
    assert.equal(request.evidence.document.sha256, sha256(PDF_BYTES));
    assert.equal(request.evidence.document.bytes, PDF_BYTES.length);
    assert.equal(request.evidence.document.contentType, "application/pdf");
    assert.equal(request.evidence.document.fileName, "signed.pdf");
    assert.equal(request.evidence.accountEmail, customer.email);
    assert.equal(request.evidence.reference, await readPublishValue(customer.client, customer.domainId));

    const stored = storedDocumentPath(request.evidence.document.storedAs);
    assert.ok(stored, "the file is on disk in the authorization directory");
    assert.ok(!stored.includes(`${"public"}`), "not under the public folder");
    assert.deepEqual(fs.readFileSync(stored), PDF_BYTES);
    const publicUrl = await fetch(`${TEST.appUrl}/${request.evidence.document.storedAs}`);
    assert.equal(publicUrl.status, 404, "the stored name is not a public URL");

    assert.equal((await domainRow(customer.domainId)).status, "PENDING", "an upload verifies nothing by itself");
    assert.equal(await prisma.ownershipProof.count({ where: { domainId: customer.domainId } }), 0);

    const [audit] = await auditRows(customer.domainId, "domain.authorization.submit");
    assert.equal(audit.actor, `customer:${customer.email}`);
    assert.equal(audit.meta.documentSha256, sha256(PDF_BYTES));
    assert.equal(audit.ip, customer.client.ip);

    const staffMail = await waitForMail({ to: TEST.adminEmail, subject: `Signed authorization waiting for review: ${customer.host}`, since });
    assert.ok(staffMail.text.includes(customer.email));
    assert.match(staffMail.text, new RegExp(`/admin/verifications\\?request=${request.id}`));

    const page = await domainPage(customer.client, customer.domainId, "manual");
    assert.match(page.html, /data-state="review"/);
    assert.match(page.html, /Waiting for review/);
    assert.ok(!page.html.includes('name="document"'), "no second upload while one is open");

    const second = await uploadAuthorization(customer.client, customer.domainId);
    assert.equal(second.error, "open");
    assert.equal((await requests(customer.domainId)).length, 1);
  });

  test("an incomplete or unsafe upload is refused and nothing is stored", async () => {
    const customer = await customerWithDomain();
    const upload = (options) => uploadAuthorization(customer.client, customer.domainId, options);
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

    assert.equal((await upload({ file: null })).error, "doc-missing");
    assert.equal((await upload({ file: { name: "letter.pdf", bytes: Buffer.from("<html><script>alert(1)</script></html>"), type: "application/pdf" } })).error, "doc-type", "a page that calls itself a PDF");
    assert.equal((await upload({ file: { name: "letter.exe", bytes: Buffer.from("MZ\u0090\u0000binary"), type: "application/pdf" } })).error, "doc-type");
    assert.equal((await upload({ fields: { ...SIGNER, signerName: "" } })).error, "signer-name");
    assert.equal((await upload({ fields: { ...SIGNER, signerTitle: " " } })).error, "signer-title");
    assert.equal((await upload({ fields: { ...SIGNER, organisation: "" } })).error, "signer-organisation");
    assert.equal((await upload({ fields: { ...SIGNER, signerEmail: "dana at example" } })).error, "signer-email");
    assert.equal((await upload({ fields: { ...SIGNER, signerPhone: "none" } })).error, "signer-phone");
    assert.equal((await upload({ confirm: false })).error, "confirm");
    assert.deepEqual(await requests(customer.domainId), [], "nothing was stored");

    // A PNG scan is fine.
    const ok = await upload({ file: { name: "scan.png", bytes: png, type: "image/png" } });
    assert.equal(ok.notice, "submitted");
    const [request] = await requests(customer.domainId);
    assert.equal(request.evidence.document.contentType, "image/png");
    assert.match(request.evidence.document.storedAs, /^auth_[0-9a-f-]{36}\.png$/);
  });

  test("a document over 10 MB is refused", async () => {
    const customer = await customerWithDomain();
    const bytes = Buffer.concat([PDF_BYTES, Buffer.alloc(10 * 1024 * 1024 + 300 * 1024, 0x20)]);
    const result = await uploadAuthorization(customer.client, customer.domainId, { file: { name: "big.pdf", bytes, type: "application/pdf" } });
    assert.equal(result.error, "doc-size");
    assert.deepEqual(await requests(customer.domainId), []);
    assert.equal((await fetch(`${TEST.appUrl}/api/health`)).status, 200);
  });

  test("the upload needs a session, the same origin and the caller's own domain", async () => {
    const owner = await customerWithDomain();
    const other = await signedInCustomer(uniqueEmail("sig"));

    const signedOut = await uploadAuthorization(new Client(), owner.domainId);
    assert.equal(signedOut.status, 303);
    assert.equal(signedOut.path, "/login");

    const crossSite = await uploadAuthorization(owner.client, owner.domainId, { origin: "https://evil.example" });
    assert.equal(crossSite.status, 403);
    const noOrigin = await uploadAuthorization(owner.client, owner.domainId, { origin: null });
    assert.equal(noOrigin.status, 403);

    const foreign = await uploadAuthorization(other.client, owner.domainId);
    assert.equal(foreign.error, "domain");
    assert.deepEqual(await requests(owner.domainId), []);
  });
});

// -------------------------------------------------------------- statement

describe("the statement and its version", () => {
  test("new requests are signed under version 2, which counts the 90 days from the day staff confirm it", async () => {
    const customer = await customerWithDomain("stmt");
    const letter = await (await customer.client.fetch(`/api/domains/${customer.domainId}/letter`)).text();
    assert.match(letter, /^Statement version: 2$/m);
    assert.match(letter.replace(/\s+/g, " "), /This authorization is valid for 90 days from the day hackmywebsite\.ai confirms it with me, unless I withdraw it earlier in writing\./);
    assert.ok(!/date of signature/.test(letter), "not the old wording");

    assert.equal((await uploadAuthorization(customer.client, customer.domainId)).notice, "submitted");
    const [request] = await requests(customer.domainId);
    assert.equal(request.evidence.statementVersion, "2", "the request keeps the version that was current at the upload");
    const review = pageText(await (await admin.get(reviewPage(request.id))).text());
    assert.match(review, /Version 2: valid for 90 days from the day we confirm it\./);
    assert.match(review, /The document must carry the line "Statement version: 2"\./);

    const approvedAt = Date.now();
    const done = await approve(admin, request.id, { channel: "phone", note: "Called the published number of the organisation and the signer confirmed it." });
    assert.equal(done.done, "approved");
    const domain = await domainRow(customer.domainId);
    const days = (domain.expiresAt.getTime() - approvedAt) / DAY;
    assert.ok(days > 89.99 && days < 90.01, `90 days from the approval (got ${days})`);
    const proof = await prisma.ownershipProof.findFirstOrThrow({ where: { domainId: customer.domainId } });
    assert.equal(proof.evidence.statementVersion, "2");
    const [audit] = await auditRows(customer.domainId, "domain.approve");
    assert.equal(audit.meta.statementVersion, "2");
  });

  test("a request signed under version 1 is still approved, counted the way its own words say", async () => {
    const customer = await customerWithDomain("stmt-v1");
    assert.equal((await uploadAuthorization(customer.client, customer.domainId)).notice, "submitted");
    const [request] = await requests(customer.domainId);
    // A request from before the statement had versions: no version in its record, uploaded ten days ago.
    const submittedAt = new Date(Date.now() - 10 * DAY);
    const { statementVersion: _current, ...older } = request.evidence;
    await prisma.domainVerification.update({ where: { id: request.id }, data: { evidence: { ...older, submittedAt: submittedAt.toISOString() }, createdAt: submittedAt } });

    const review = pageText(await (await admin.get(reviewPage(request.id))).text());
    assert.match(review, /Version 1: valid for 90 days from the date of signature\./);
    assert.match(review, /an approval is valid for 90 days from the day of the upload, the closest date to the signature that we hold/);

    const done = await approve(admin, request.id, { channel: "email", note: "Mailed the role address of the organisation and the signer confirmed it." });
    assert.equal(done.done, "approved");
    const domain = await domainRow(customer.domainId);
    assert.equal(domain.status, "VERIFIED");
    assert.equal(domain.expiresAt.getTime(), submittedAt.getTime() + 90 * DAY, "90 days from the upload, as version 1 says");
    const proof = await prisma.ownershipProof.findFirstOrThrow({ where: { domainId: customer.domainId } });
    assert.equal(proof.evidence.statementVersion, "1");
    assert.equal(proof.validUntil.getTime(), domain.expiresAt.getTime());
    assert.equal((await auditRows(customer.domainId, "domain.approve"))[0].meta.statementVersion, "1");

    // It is a valid proof like any other.
    const result = await recheckAsStaff(admin, customer.domainId);
    assert.deepEqual({ ok: result.ok, live: result.live, proofId: result.proofId }, { ok: true, live: false, proofId: proof.id });
  });
});

// ----------------------------------------------------------------- review

describe("staff review", () => {
  test("the review page shows the submission and serves the document to staff only, audited", async () => {
    const customer = await customerWithRequest();
    const list = await (await admin.get("/admin/verifications")).text();
    assert.ok(list.includes(customer.host), "the request is in the waiting list");

    const review = await (await admin.get(reviewPage(customer.request.id))).text();
    for (const expected of [customer.host, customer.email, SIGNER.signerName, SIGNER.organisation, SIGNER.signerPhone, sha256(PDF_BYTES), customer.client.ip]) {
      assert.ok(review.includes(expected), `the review shows ${expected}`);
    }

    const download = await admin.fetch(`/admin/verifications/${customer.request.id}/document`);
    assert.equal(download.status, 200);
    assert.equal(download.headers.get("content-type"), "application/pdf");
    assert.match(download.headers.get("content-disposition"), /^attachment; filename="signed\.pdf"$/);
    assert.equal(download.headers.get("x-content-type-options"), "nosniff");
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), PDF_BYTES);
    const [audit] = await auditRows(customer.domainId, "domain.authorization.download");
    assert.equal(audit.actor, `admin:${TEST.adminEmail}`);

    assert.equal((await customer.client.fetch(`/admin/verifications/${customer.request.id}/document`)).status, 404, "not for the customer");
    const signedOut = await new Client().fetch(`/admin/verifications/${customer.request.id}/document`);
    assert.ok([302, 303, 307].includes(signedOut.status));
    assert.equal((await auditRows(customer.domainId, "domain.authorization.download")).length, 1);
  });

  test("an approval needs a channel and a note, then verifies the domain with a full proof", async () => {
    const customer = await customerWithRequest();
    const since = Date.now();

    assert.equal((await approve(admin, customer.request.id, { channel: "phone", note: "ok" })).error, "note");
    assert.equal((await approve(admin, customer.request.id, { channel: "carrier pigeon", note: "Called the office and spoke to the signer." })).error, "channel");
    assert.equal((await domainRow(customer.domainId)).status, "PENDING");

    const note = "Called the switchboard number on the company site, was put through to Dana Smith, who confirmed the letter.";
    const done = await approve(admin, customer.request.id, { channel: "phone", note });
    assert.equal(done.status, 303);
    assert.equal(done.done, "approved");
    assert.equal(done.domain, customer.domainId);

    const domain = await domainRow(customer.domainId);
    assert.equal(domain.status, "VERIFIED");
    assert.equal(domain.verifiedMethod, "manual");
    assert.ok(domain.expiresAt.getTime() > Date.now() + 89 * DAY && domain.expiresAt.getTime() < Date.now() + 91 * DAY);

    const [proof, ...rest] = await prisma.ownershipProof.findMany({ where: { domainId: domain.id } });
    assert.equal(rest.length, 0);
    assert.equal(proof.method, "manual");
    assert.equal(proof.accountEmail, customer.email, "the proof belongs to the customer, not to the reviewer");
    assert.equal(proof.userId, customer.user.id);
    assert.equal(proof.ip, customer.client.ip, "the address of the upload");
    assert.equal(proof.evidence.document.sha256, sha256(PDF_BYTES));
    assert.equal(proof.evidence.signer.name, SIGNER.signerName);
    assert.equal(proof.evidence.review.by, TEST.adminEmail);
    assert.equal(proof.evidence.review.note, note);
    assert.match(proof.evidence.review.channel, /Phone call/);
    assert.equal(proof.evidence.review.decision, "approved");
    assert.equal(proof.evidence.requestId, customer.request.id);

    const [request] = await requests(customer.domainId);
    assert.ok(request.usedAt && request.verifiedAt, "the request is closed as approved");
    const [audit] = await auditRows(customer.domainId, "domain.approve");
    assert.equal(audit.actor, `admin:${TEST.adminEmail}`);
    assert.equal(audit.meta.note, note);
    assert.equal(audit.meta.channel, "phone");
    assert.equal(audit.meta.proofId, proof.id);

    const mail = await waitForMail({ to: customer.email, subject: `Signed authorization for ${customer.host} approved`, since });
    assert.match(mail.text, /Our staff confirmed the signer and approved the signed authorization/);
    assert.match(mail.text, /The verification is valid until /);
    assert.ok(await prisma.notification.findFirst({ where: { userId: customer.user.id, kind: "verification_approved", title: `Signed authorization for ${customer.host} approved` } }));

    const result = await recheckAsStaff(admin, customer.domainId);
    assert.deepEqual({ ok: result.ok, live: result.live, proofId: result.proofId }, { ok: true, live: false, proofId: proof.id });

    // A decided request cannot be decided again.
    const closed = await (await admin.get(reviewPage(customer.request.id))).text();
    assert.ok(!closed.includes('name="channel"'), "no approve form on a decided request");
    assert.match(closed, /Approved by admin@hackmywebsite\.test/);

    const page = await domainPage(customer.client, customer.domainId, "manual");
    assert.match(page.html, /data-state="verified"/);
    assert.ok(page.html.includes(SIGNER.signerName), "the customer sees who signed");
  });

  test("a rejection needs a reason, tells the customer and lets them upload again", async () => {
    const customer = await customerWithRequest();
    const since = Date.now();
    // A rejection names how staff checked the request (D6) and gives a reason.
    assert.equal((await reject(admin, customer.request.id, { note: "The signature is missing." })).error, "channel");
    assert.equal((await reject(admin, customer.request.id, { note: "no", channel: "none" })).error, "note");

    const note = "The signature is missing and the letter names another domain.";
    const done = await reject(admin, customer.request.id, { note, channel: "none" });
    assert.equal(done.done, "rejected");
    assert.equal((await domainRow(customer.domainId)).status, "PENDING");
    assert.equal(await prisma.ownershipProof.count({ where: { domainId: customer.domainId } }), 0);

    const [request] = await requests(customer.domainId);
    assert.ok(request.usedAt);
    assert.equal(request.verifiedAt, null);
    assert.equal(request.lastError, `rejected: ${note}`);
    assert.equal(request.evidence.review.decision, "rejected");
    const [audit] = await auditRows(customer.domainId, "domain.reject");
    assert.equal(audit.actor, `admin:${TEST.adminEmail}`);
    assert.equal(audit.meta.note, note);

    const mail = await waitForMail({ to: customer.email, subject: `Signed authorization for ${customer.host} was not accepted`, since });
    assert.ok(mail.text.includes(note));

    const page = await domainPage(customer.client, customer.domainId, "manual");
    assert.ok(page.html.includes(note), "the customer reads the reason");
    assert.ok(page.html.includes('name="document"'), "and can upload again");
    assert.equal((await uploadAuthorization(customer.client, customer.domainId)).notice, "submitted");
    assert.equal((await requests(customer.domainId)).length, 2);

    // The rejected request is closed for good; the new one can be decided on its own.
    const rejectedPage = await (await admin.get(reviewPage(customer.request.id))).text();
    assert.ok(!rejectedPage.includes('name="channel"'), "no approve form on a rejected request");
    const [, renewed] = await requests(customer.domainId);
    assert.equal((await approve(admin, renewed.id, { channel: "email", note: "Mailed security@ at the organisation, they confirmed the signer." })).done, "approved");
  });

  test("staff cannot decide on a request from their own account", async () => {
    const host = uniqueHost("self");
    const added = await addDomain(admin, host);
    assert.equal(added.notice, "added");
    assert.equal((await uploadAuthorization(admin, added.domain)).notice, "submitted");
    const [request] = await requests(added.domain);

    const note = "I know this signer personally and can confirm the letter.";
    assert.equal((await approve(admin, request.id, { channel: "in-person", note })).error, "self");
    assert.equal((await reject(admin, request.id, { note, channel: "none" })).error, "self");
    assert.equal((await domainRow(added.domain)).status, "PENDING");
    assert.equal((await requests(added.domain))[0].usedAt, null, "still waiting for another member of staff");
    assert.equal((await auditRows(added.domain, "domain.approve")).length, 0);
  });

  test("an upload and an approval are refused while the host points at a private address (D5)", { skip: needsNetwork() }, async () => {
    const customer = await customerWithDomain("sig-private");
    await dns.set(customer.host, "A", ["10.0.0.5"]);
    const refused = await uploadAuthorization(customer.client, customer.domainId);
    assert.equal(refused.error, "private");
    assert.deepEqual(await requests(customer.domainId), [], "nobody has to review a document for such a host");
    const message = pageText(await (await customer.client.get(`/domains?domain=${customer.domainId}&method=manual&error=private`)).text());
    assert.match(message, /This host points at a private or reserved address\. Only sites on a public address can be verified and tested\./);

    // Public at the upload, private again by the time staff decide: a signature does not make it a target.
    await dns.remove(customer.host);
    assert.equal((await uploadAuthorization(customer.client, customer.domainId)).notice, "submitted");
    const [request] = await requests(customer.domainId);
    await dns.set(`www.${customer.host}`, "A", ["192.168.1.20"]);
    const note = "Called the published number of the organisation and the signer confirmed the statement.";
    const blocked = await approve(admin, request.id, { channel: "phone", note });
    assert.equal(blocked.error, "private");
    assert.equal(blocked.request, request.id, "staff stay on the review");
    const review = pageText(await (await admin.get(`${reviewPage(request.id)}&error=private`)).text());
    assert.match(review, /This host points at a private or reserved address right now, so it cannot be approved\. Reject the request and tell the customer why\./);
    assert.equal((await domainRow(customer.domainId)).status, "PENDING");
    assert.equal((await requests(customer.domainId))[0].usedAt, null, "the request still waits for a decision");
    assert.equal(await prisma.ownershipProof.count({ where: { domainId: customer.domainId } }), 0);
    assert.equal((await auditRows(customer.domainId, "domain.approve")).length, 0);

    await dns.remove(`www.${customer.host}`);
    assert.equal((await approve(admin, request.id, { channel: "phone", note })).done, "approved");
    const proof = await prisma.ownershipProof.findFirstOrThrow({ where: { domainId: customer.domainId } });
    assert.deepEqual(proof.evidence.addresses, { host: [], www: [] }, "where the host pointed at the approval is part of the record");
  });

  test("a customer cannot reach the staff actions", async () => {
    const customer = await customerWithRequest();
    const page = await customer.client.fetch(reviewPage(customer.request.id));
    assert.equal(page.status, 404);
    await assert.rejects(() => approve(customer.client, customer.request.id, { channel: "phone", note: "I approve my own request, thank you very much." }));
    assert.equal((await domainRow(customer.domainId)).status, "PENDING");
    const leaked = await inbox({ to: customer.email, subject: "approved" });
    assert.equal(leaked.length, 0);
  });
});
