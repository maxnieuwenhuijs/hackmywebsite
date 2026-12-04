// The public site may only promise what the product does.
// docs/REPORT-DELIVERY.md section 1 lists claims we must not make, and the packages
// on the homepage must be the packages the portal sells (src/lib/packages.ts).

import { before, test } from "node:test";
import assert from "node:assert/strict";
import { TEST } from "../support/env.mjs";
import { waitForApp } from "../support/http.mjs";

let home = "";

function textOf(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replaceAll("&#x27;", "'")
    .replaceAll("&amp;", "&")
    .replace(/\s+/g, " ");
}

before(async () => {
  await waitForApp();
  const response = await fetch(`${TEST.appUrl}/`);
  assert.equal(response.status, 200);
  home = textOf(await response.text());
});

test("the hero text is unchanged", () => {
  assert.match(home, /You gotta hack yourself/);
  assert.match(home, /before they wreck yourself\./);
  assert.match(home, /Cause they'll be bad for your health/);
  assert.match(home, /They come real stealth, dropping swarms on your \.coms/);
  assert.match(home, /Sounding no alarms/);
});

test("the homepage sells the packages the portal sells, at the same prices", () => {
  // Fixed prices for the Quick scan and the Pentest, a "from" price for Deep, and one package on request.
  for (const [name, price] of [["Quick scan", "€249"], ["Pentest", "€990"], ["Deep", "[Ff]rom €2,490"]]) {
    assert.match(home, new RegExp(`${name}[^€]{0,80}${price}\\b`), `${name} at ${price}`);
  }
  assert.match(home, /Larger or recurring[^€]{0,80}On request/, "the package on request");
  for (const stale of ["Starter", "Enterprise", "most chosen"]) {
    assert.ok(!home.includes(stale), `stale tier copy still present: ${stale}`);
  }
  // Prices are in euros, and there is no budget for a customer to choose any more.
  assert.doesNotMatch(home, /\$\d/, "no dollar amount");
  assert.doesNotMatch(home, /between \$50 and \$10,000|budget cap/i, "no budget range");
});

test("no claim that the report design forbids", () => {
  const forbidden = [
    /never hold a readable copy/i,
    /before it reaches us/i,
    /a key that never reaches us/i,
    /even we cannot read what was found/i,
    /zero[- ]knowledge/i,
  ];
  for (const pattern of forbidden) assert.doesNotMatch(home, pattern);
});

test("the honest version of the sealing promise is there", () => {
  assert.match(home, /only download ciphertext|download only ciphertext|nothing but ciphertext/i);
  assert.match(home, /passphrase that never leaves your device/i);
});

test("no em dash and no emoji in the public copy", async () => {
  for (const path of ["/", "/sample-report", "/abuse", "/login"]) {
    const page = textOf(await (await fetch(`${TEST.appUrl}${path}`)).text());
    assert.ok(!page.includes("—"), `em dash on ${path}`);
    assert.doesNotMatch(page, /\p{Extended_Pictographic}/u, `emoji on ${path}`);
  }
});

test("money and stop claims say what the code does", async () => {
  // The clean-result rule keeps the lower of the charge and €50: it is not a flat fee.
  assert.doesNotMatch(home, /flat [€$]50/i);
  assert.match(home, /at most €50/);
  // Unused budget goes back to the balance, which expires: it does not simply "stay".
  assert.doesNotMatch(home, /stays on your account/i);
  assert.match(home, /42 days/);
  // A stop order takes up to ten minutes. The abuse page must not promise an instant stop.
  const abuse = textOf(await (await fetch(`${TEST.appUrl}/abuse`)).text());
  assert.doesNotMatch(abuse, /right away/i);
  assert.match(abuse, /within about ten minutes/);
});

test("the ways to prove ownership carry the names the portal uses", () => {
  for (const name of ["DNS record", "File on the site", "Meta tag", "Role mailbox", "Signed authorization"]) {
    assert.ok(home.includes(name), `method name missing on the homepage: ${name}`);
  }
  assert.doesNotMatch(home, /work email/i);
});
