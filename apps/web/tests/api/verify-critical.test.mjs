// Regression tests for the two holes that let anyone "verify" a domain they do not control.
//
// 1. The role-mailbox method used to create a code on the server and show it on the
//    page ("Set up Work email"): no mail, no mailbox, verified in seconds.
// 2. The code could be mailed to ANY address at the host (a Gmail user could verify
//    gmail.com), and the address was not even checked to be one address.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { disconnect, prisma } from "../support/db.mjs";
import { uniqueEmail, uniqueHost } from "../support/factories.mjs";
import { waitForApp } from "../support/http.mjs";
import { inbox, waitForMail } from "../support/mail.mjs";
import { addDomain, codeFromMail, domainPage, enterCode, otherCode, sendCode, signedInCustomer } from "../support/verify.mjs";

before(async () => {
  await waitForApp();
});

after(async () => {
  await disconnect();
});

const emailRows = (domainId) => prisma.domainVerification.findMany({ where: { domainId, method: "email" } });
const status = async (domainId) => (await prisma.domain.findUniqueOrThrow({ where: { id: domainId } })).status;

/** Mail that reached anybody whose address contains one of the fragments. */
async function mailTo(since, ...fragments) {
  await new Promise((resolve) => setTimeout(resolve, 800));
  return (await inbox({ since })).filter((message) => message.to.some((to) => fragments.some((fragment) => to.includes(fragment)))).map((message) => message.to);
}

/** The code as a value of its own, not as part of a longer number such as a timestamp. */
const standsAlone = (code) => new RegExp(`(?<![0-9A-Za-z])${code}(?![0-9A-Za-z])`);

test("hole 1: opening the role-mailbox method creates no code, shows none and mails nobody", async () => {
  const { client } = await signedInCustomer(uniqueEmail("crit"));
  const host = uniqueHost("crit");
  const since = Date.now();
  const added = await addDomain(client, host);
  assert.equal(added.status, 303);
  assert.equal(added.notice, "added");
  for (const parameter of ["token", "code", "devCode"]) assert.ok(!(parameter in added), `the redirect after adding a domain has no ${parameter} parameter`);

  // Visit every screen of the domain, those of the role mailbox twice.
  for (const [method, step] of [[], ["choose"], ["dns"], ["file"], ["meta"], ["email"], ["email", "code"], ["manual"], ["email"], ["email", "code"]]) {
    const page = await domainPage(client, added.domain, method, step);
    assert.equal(page.status, 200, method);
  }
  assert.deepEqual(await emailRows(added.domain), [], "no code exists before one is requested by mail");

  // The old page offered a form that minted a code without mailing it. There is no such form any more.
  const pages = await Promise.all([domainPage(client, added.domain, "email", "mailbox"), domainPage(client, added.domain, "email", "code")]);
  const forms = pages.flatMap((page) => [...page.html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/gi)].map((match) => match[0]));
  assert.ok(forms.some((form) => form.includes('name="email"')) && forms.some((form) => form.includes('name="code"')), "both forms are there, so the next assertion means something");
  const prepare = forms.filter((form) => form.includes('name="method" value="email"') && !form.includes('name="code"'));
  assert.equal(prepare.length, 0, "no form sets up the email method without a code field");
  for (const page of pages) assert.ok(!/Enter this code in the form below/i.test(page.html));

  // Guessing without a mailed code gets nowhere, whatever is typed.
  for (const guess of ["00000000", "12345678", "99999999"]) {
    const tried = await enterCode(client, added.domain, guess);
    assert.equal(tried.error, "no-code", guess);
  }
  assert.equal(await status(added.domain), "PENDING");
  assert.deepEqual(await mailTo(since, host), [], "nobody was mailed");
});

test("hole 1: a mailed code never appears in a URL or on the page (D2)", async () => {
  const { client } = await signedInCustomer(uniqueEmail("crit"));
  const host = uniqueHost("crit");
  const added = await addDomain(client, host);
  const since = Date.now();

  const sent = await sendCode(client, added.domain, `security@${host}`);
  assert.equal(sent.status, 303);
  assert.equal(sent.notice, "sent");
  const code = codeFromMail(await waitForMail({ to: `security@${host}`, since }));

  assert.deepEqual(Object.keys(sent).sort(), ["domain", "method", "notice", "path", "status"], "the redirect has no extra parameters such as token or devCode");
  assert.ok(!Object.values(sent).includes(code), "the redirect after sending does not carry the code");
  for (const [method, step] of [[], ["email", "mailbox"], ["email", "code"], ["dns"], ["manual"]]) {
    const page = await domainPage(client, added.domain, method, step);
    assert.ok(!standsAlone(code).test(page.html), `the code is not on the page: ${method} ${step}`);
  }
  const [row] = await emailRows(added.domain);
  assert.match(row.tokenHash, /^[0-9a-f]{64}$/, "only a keyed hash is stored");
  assert.ok(!standsAlone(code).test(JSON.stringify(row.evidence)), "the code is not in the stored evidence");

  // Without the mailbox the page is of no use: a wrong code fails.
  const wrong = await enterCode(client, added.domain, otherCode(code));
  assert.equal(wrong.error, "code-wrong");
  assert.equal(await status(added.domain), "PENDING");
  // And the real code, which only the mailbox knows, works.
  const right = await enterCode(client, added.domain, code);
  assert.equal(right.notice, "verified");
  assert.equal(await status(added.domain), "VERIFIED");
});

test("hole 2: a code goes to a role mailbox at the exact host and to nobody else (D1)", async () => {
  const { client, email } = await signedInCustomer(uniqueEmail("crit"));
  const host = uniqueHost("crit");
  const added = await addDomain(client, host);
  const since = Date.now();

  const refused = {
    [`anyone@${host}`]: "mailbox-role",
    [`${email.split("@")[0]}@${host}`]: "mailbox-role",
    [`security+me@${host}`]: "mailbox-role",
    [`security@sub.${host}`]: "mailbox-host",
    [email]: "mailbox-host",
    [`attacker@evil.e2e.test,security@${host}`]: "mailbox-invalid",
    [`attacker@evil.e2e.test security@${host}`]: "mailbox-invalid",
    [`Security Team <security@${host}>`]: "mailbox-invalid",
  };
  for (const [address, error] of Object.entries(refused)) {
    const result = await sendCode(client, added.domain, address);
    assert.equal(result.status, 303, address);
    assert.equal(result.error, error, address);
  }
  assert.deepEqual(await emailRows(added.domain), [], "a refused address creates no code");
  assert.deepEqual(await mailTo(since, host, "evil.e2e.test", email), [], "no mail left for a refused address");

  // The control: a role mailbox is accepted, and exactly one recipient gets the mail.
  const ok = await sendCode(client, added.domain, `abuse@${host}`);
  assert.equal(ok.notice, "sent");
  const message = await waitForMail({ to: `abuse@${host}`, since });
  assert.deepEqual(message.to, [`abuse@${host}`]);
  assert.equal(await status(added.domain), "PENDING", "sending a code verifies nothing");
});
