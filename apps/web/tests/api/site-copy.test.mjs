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
  assert.match(home, /We cannot read stored reports/);
  assert.match(home, /recovery kit/i);
});

test("no em dash and no emoji in the public copy", async () => {
  for (const path of ["/", "/sample-report", "/abuse", "/login"]) {
    const page = textOf(await (await fetch(`${TEST.appUrl}${path}`)).text());
    assert.ok(!page.includes("—"), `em dash on ${path}`);
    assert.doesNotMatch(page, /\p{Extended_Pictographic}/u, `emoji on ${path}`);
  }
});

test("money and stop claims say what the code does", async () => {
  // The clean-result rule keeps a fixed amount per package: it is not one flat fee. One note under the packages names them all.
  assert.doesNotMatch(home, /flat [€$]50/i);
  assert.match(home, /\* If we find nothing, you pay only: Quick scan €50 · Pentest €100 · Deep €200\. The rest goes back to your balance\./);
  // Unused budget goes back to the balance, which expires: it does not simply "stay".
  assert.doesNotMatch(home, /stays on your account/i);
  assert.match(home, /42 days/);
  // A stop order takes up to ten minutes. The abuse page must not promise an instant stop.
  const abuse = textOf(await (await fetch(`${TEST.appUrl}/abuse`)).text());
  assert.doesNotMatch(abuse, /right away/i);
  assert.match(abuse, /within about ten minutes/);
});

test("the price cards are in the visitor's language, Elite included", async () => {
  const dutch = textOf(await (await fetch(`${TEST.appUrl}/nl`)).text());
  assert.match(dutch, /Probeer onze nieuwste Elite-agents/);
  assert.match(dutch, /Starten met Elite/);
  assert.match(dutch, /\* Vinden we niets, dan betaal je alleen: Snelle scan € 50 · Pentest € 100 · Deep € 200\./);
  assert.match(dutch, /\* Vinden we niets, dan betaal je alleen: Snelle scan € 100 · Pentest € 150 · Deep € 300\./);
  for (const english of [/Try our latest/i, /Start (with )?Elite/i, /Elite prices/i, /we keep/i, /find nothing/i]) {
    assert.doesNotMatch(dutch, english);
  }
});

test("the ways to prove ownership carry the names the portal uses", () => {
  for (const name of ["DNS record", "File on the site", "Meta tag", "Role mailbox", "Signed authorization"]) {
    assert.ok(home.includes(name), `method name missing on the homepage: ${name}`);
  }
  assert.doesNotMatch(home, /work email/i);
});

test("the home page shows no reviews while the only ones we have are invented examples", async () => {
  // src/app/page.tsx switches the section off (SHOW_REVIEWS). The cards in src/components/review-marquee.tsx
  // are placeholders: no visitor may read them as words of real customers.
  const html = await (await fetch(`${TEST.appUrl}/`)).text();
  assert.ok(!html.includes("data-reviews"), "the section is not on the page");
  assert.ok(!home.includes("What others say about us."), "its title is gone");
  for (const placeholder of ["shopnorth.example", "fitplan.example", "studioark.example", "bookly.example", "greenbox.example", "lumen-legal.example", "Laura M."]) {
    assert.ok(!html.includes(placeholder), `${placeholder} is not on the page`);
  }
  // The sections around it are still there.
  assert.ok(html.includes('id="guides"'));
});
