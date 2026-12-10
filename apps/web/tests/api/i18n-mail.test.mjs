// Mail and notifications in the recipient's language (multi-language phase 1b).
// The locale files other than English still hold English copies, so the tests check the key path:
// the subject equals the value of that key in de.json, and the house template carries lang="de".

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { disconnect, prisma } from "../support/db.mjs";
import { WEB_ROOT } from "../support/env.mjs";
import { createCustomer, uniqueEmail } from "../support/factories.mjs";
import { Client, waitForApp } from "../support/http.mjs";
import { waitForMail } from "../support/mail.mjs";
import { notify, requestSignInLink, signInWithMagicLink } from "../support/mail-area.mjs";
import { textOf } from "../support/runs.mjs";

const de = JSON.parse(fs.readFileSync(path.join(WEB_ROOT, "messages", "de.json"), "utf8"));
const en = JSON.parse(fs.readFileSync(path.join(WEB_ROOT, "messages", "en.json"), "utf8"));
const get = (messages, key) => key.split(".").reduce((node, part) => node?.[part], messages);

before(async () => {
  await waitForApp();
});

after(async () => {
  await disconnect();
});

test("a sign-in link to an address without an account uses the language of the request", async () => {
  const email = uniqueEmail("i18n-signin");
  const client = new Client();
  client.cookies.set("hmw-locale", "de");
  const since = Date.now();
  const requested = await requestSignInLink(client, email);
  assert.equal(requested.status, 303);
  const message = await waitForMail({ to: email, since });
  assert.equal(message.subject, get(de, "emails.signIn.subject"));
  assert.ok(message.html.includes('<html lang="de">'), "the template is rendered for de");
  assert.ok(message.text.includes(get(de, "emails.layout.about")));
});

test("without a language choice the sign-in mail stays English, byte for byte", async () => {
  const email = uniqueEmail("i18n-signin-en");
  const since = Date.now();
  await requestSignInLink(new Client(), email);
  const message = await waitForMail({ to: email, since });
  assert.equal(message.subject, "Your sign-in link for hackmywebsite.ai");
  assert.ok(message.html.includes('<html lang="en">'));
});

test("signing in remembers the language of the browser on the account", async () => {
  const email = uniqueEmail("i18n-remember");
  const client = new Client();
  client.cookies.set("hmw-locale", "de");
  // The mail is German now, so wait for it by address, not by the English subject.
  await signInWithMagicLink(client, email, { waitForMail, subject: null });
  const user = await prisma.user.findUnique({ where: { email }, select: { locale: true } });
  assert.equal(user?.locale, "de");
});

test("a keyed notification is stored with its key and mailed in the account's language", async () => {
  const { user } = await createCustomer({ email: uniqueEmail("i18n-notify") });
  await prisma.user.update({ where: { id: user.id }, data: { locale: "de" } });
  const since = Date.now();
  const created = await notify({ userId: user.id, kind: "account", key: "accountDeletionCancelled", href: "/account", email: true });

  const row = await prisma.notification.findUnique({ where: { id: created.id } });
  assert.equal(row.messageKey, "accountDeletionCancelled");
  // The stored text is the English one, for older readers and staff views.
  assert.equal(row.title, get(en, "notifications.accountDeletionCancelled.title"));
  assert.equal(row.body, get(en, "notifications.accountDeletionCancelled.body"));

  const message = await waitForMail({ to: user.email, since });
  assert.equal(message.subject, get(de, "notifications.accountDeletionCancelled.title"));
  assert.ok(message.text.includes(get(de, "notifications.accountDeletionCancelled.body")));
  assert.ok(message.text.includes(`${get(de, "notifications.cta.portal")}:`));
  assert.ok(message.html.includes('<html lang="de">'));
});

test("a notice made of sentences is stored in English, and shown and mailed in the account's language", async () => {
  const { user } = await createCustomer({ email: uniqueEmail("i18n-lines") });
  await prisma.user.update({ where: { id: user.id }, data: { locale: "de" } });
  const lines = ["runFailed", "noteTries", "queueAgain", "walletShows"];
  const text = (messages) => lines.map((line) => get(messages, `notifications.lines.${line}`)).join(" ");
  const since = Date.now();
  // A null is a sentence that does not apply.
  const created = await notify({
    userId: user.id,
    kind: "failed",
    key: "runFailed",
    params: { host: "example.com" },
    lines: [lines[0], lines[1], null, lines[2], lines[3]],
    href: "/assessments",
    email: true,
  });

  const row = await prisma.notification.findUnique({ where: { id: created.id } });
  assert.equal(row.body, text(en));
  assert.deepEqual(row.messageParams.lines, lines);

  const message = await waitForMail({ to: user.email, since });
  assert.notEqual(text(de), text(en));
  assert.ok(message.text.includes(text(de)), message.text);

  const client = new Client();
  await client.loginAs(user.email);
  client.cookies.set("hmw-locale", "de");
  const page = textOf(await (await client.get("/notifications")).text());
  assert.ok(page.includes(text(de)), "the notifications page shows it in German");
  client.cookies.set("hmw-locale", "en");
  assert.ok(textOf(await (await client.get("/notifications")).text()).includes(text(en)), "and in English for who reads English");
});

test("a day and percentages in a notice are written the reader's way", async () => {
  const { user } = await createCustomer({ email: uniqueEmail("i18n-values") });
  await prisma.user.update({ where: { id: user.id }, data: { locale: "de" } });
  const bodyOf = async (id) => (await prisma.notification.findUnique({ where: { id } })).body;

  let since = Date.now();
  const verified = await notify({
    userId: user.id,
    kind: "verification",
    key: "verificationVerified",
    params: { host: "example.com", method: "dns", untilDay: "2027-03-10" },
    lines: ["provenBy", "validUntil"],
    email: true,
  });
  assert.equal(await bodyOf(verified.id), "Proven by a DNS record. The verification is valid until 10 March 2027.");
  assert.ok((await waitForMail({ to: user.email, since })).text.includes("10. März 2027"));

  since = Date.now();
  const started = await notify({
    userId: user.id,
    kind: "started",
    key: "runStarted",
    params: { host: "example.com", atPcts: "25,50,75" },
    lines: ["runStarted"],
    email: true,
  });
  assert.equal(await bodyOf(started.id), "The swarm is now working on example.com. You get a progress update at 25%, 50% and 75% of the budget.");
  assert.match((await waitForMail({ to: user.email, since })).text, /25\s%, 50\s% und 75\s%/);
});

test("a notice with a sentence that does not exist, or lacks a value, shows its stored text", async () => {
  const { user } = await createCustomer({ email: uniqueEmail("i18n-broken") });
  for (const lines of [["runFailed", "noSuchSentence"], ["runFailed", "proofExpired"]]) {
    const created = await notify({ userId: user.id, kind: "failed", key: "runFailed", params: {}, lines, body: "Stored text." });
    assert.equal((await prisma.notification.findUnique({ where: { id: created.id } })).body, "Stored text.");
  }
});
