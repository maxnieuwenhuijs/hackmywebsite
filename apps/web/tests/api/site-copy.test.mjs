// The public site may only promise what the product does.
// docs/REPORT-DELIVERY.md section 1 lists claims we must not make, and the packages
// on the homepage must be the packages the portal sells (src/lib/packages.ts).

import { before, test } from "node:test";
import assert from "node:assert/strict";
import { TEST } from "../support/env.mjs";
import { waitForApp } from "../support/http.mjs";

let home = "";
let homeHtml = "";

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
  homeHtml = await response.text();
  home = textOf(homeHtml);
});

/** Every block of structured data on a page, as one list of things. */
function structuredData(html) {
  return [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].flatMap(([, json]) => {
    const data = JSON.parse(json);
    return data["@graph"] ?? [data];
  });
}

test("the hero says what the service is, with the line the site is named after above it", () => {
  // One headline that names the service, and one sentence with the lowest price and whose site it is for.
  assert.equal(textOf(homeHtml.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)[1]).trim(), "Have your website tested by AI agents, before a hacker does it.");
  assert.match(home, /A security test at a fixed price, from €249 ?\. Only your own site, and only you read the report\./);
  // The line stays, small and above the headline, marked as English for a screen reader on a page in another language.
  assert.match(homeHtml, /<p lang="en"[^>]*data-hero-line[^>]*>\s*You gotta hack yourself before they wreck yourself\.\s*<\/p>/);
  assert.ok(homeHtml.indexOf("data-hero-line") < homeHtml.indexOf("<h1"), "the line comes before the headline");
  // The rest of the verse is gone: it said nothing about the service.
  for (const gone of ["bad for your health", "dropping swarms", "Sounding no alarms"]) assert.ok(!home.includes(gone), gone);
  // Two buttons: the packages, and how a test goes. Neither sends a visitor to a sign-in form.
  assert.match(homeHtml, /<a[^>]*href="#pricing"[^>]*data-hero-packages[^>]*>View the packages<\/a>/);
  assert.match(homeHtml, /<a[^>]*href="#how"[^>]*data-hero-how[^>]*>See how a test goes/);
  assert.equal(homeHtml.match(/<title>([^<]*)<\/title>/)[1], "Security test for your website by AI agents | hackmywebsite.ai");
});

test("a Start button on a price card names its package, with and without Elite", () => {
  for (const address of ["/start?package=quick-scan", "/start?package=pentest", "/start?package=deep"]) {
    assert.ok(homeHtml.includes(`href="${address}"`), address);
    assert.ok(homeHtml.includes(`href="${address}&amp;premium=1"`), `${address} with Elite`);
  }
  // Above the prices a button leads to them: a visitor picks a package before signing in.
  const choose = [...homeHtml.matchAll(/<a[^>]*data-cta="packages"[^>]*>/g)].map(([tag]) => tag);
  assert.ok(choose.length >= 2, `${choose.length} buttons`);
  for (const tag of choose) assert.match(tag, /href="#pricing"/);
  assert.match(home, /Choose your package/);
  // The block that sent a visitor past four sections to the prices is gone.
  for (const gone of ["View prices", "Now it is your site's turn"]) assert.ok(!home.includes(gone), gone);
});

test("under the prices one sentence says what a test costs at most", () => {
  assert.match(home, /You pay the package price up front, excluding VAT, and a test never costs more\. If you stop a test early or we find nothing, the rest goes back to your balance\./);
});

test("a quote is asked at one address, which is on the page as text with the phone number", () => {
  const quote = homeHtml.match(/<a[^>]*data-quote="true"[^>]*>/)[0];
  assert.match(quote, /href="mailto:info@hackmywebsite\.ai\?subject=Larger%20or%20recurring%20tests"/);
  // Someone without a mail program on this computer can still copy the address or call.
  const contact = homeHtml.match(/<p[^>]*data-quote-contact[^>]*>([\s\S]*?)<\/p>/)[1];
  assert.match(textOf(contact), /info@hackmywebsite\.ai/);
  assert.match(contact, /href="tel:\+31\d{9}"/);
});

test("a customer is given one address on every public page", async () => {
  for (const path of ["/", "/nl", "/sample-report", "/guides", "/login", "/abuse", "/referral", "/legal/terms", "/legal/privacy", "/legal/cookies", "/legal/referral-terms"]) {
    const html = path === "/" ? homeHtml : await (await fetch(`${TEST.appUrl}${path}`)).text();
    const addresses = new Set(html.match(/[a-z0-9.-]+@hackmywebsite\.ai/g) ?? []);
    // The abuse address is for a stranger who sees traffic: a second address on purpose.
    for (const address of addresses) assert.ok(["info@hackmywebsite.ai", "abuse@hackmywebsite.ai"].includes(address), `${path}: ${address}`);
  }
});

test("the homepage tells a search engine who we are, what we sell and what people ask", async () => {
  const things = structuredData(homeHtml);
  const of = (type) => things.filter((thing) => thing["@type"] === type);
  const [organization] = of("Organization");
  assert.equal(organization.name, "hackmywebsite.ai");
  assert.equal(organization.email, "info@hackmywebsite.ai");
  assert.equal(organization.address.addressCountry, "NL");
  const [service] = of("Service");
  assert.equal(service.name, "Website security test");
  assert.equal(service.provider["@id"], organization["@id"]);
  // One offer per package, at the price of the portal, in euros and before VAT.
  assert.deepEqual(service.offers.map((offer) => [offer.name, offer.price ?? null, offer.priceSpecification.minPrice ?? null, offer.priceCurrency]), [
    ["Quick scan", 249, null, "EUR"],
    ["Pentest", 990, null, "EUR"],
    ["Deep", null, 2490, "EUR"],
  ]);
  for (const offer of service.offers) {
    assert.equal(offer.priceSpecification.valueAddedTaxIncluded, false, offer.name);
    assert.match(offer.url, /\/start\?package=(quick-scan|pentest|deep)$/, offer.name);
  }
  // The questions are the ones a visitor can read on the page, with the same answers.
  const [faq] = of("FAQPage");
  assert.ok(faq.mainEntity.length >= 5, `${faq.mainEntity.length} questions`);
  for (const { name, acceptedAnswer } of faq.mainEntity) {
    assert.ok(home.includes(name), name);
    assert.ok(acceptedAnswer.text.length > 20 && !/\{[a-zA-Z]+\}/.test(acceptedAnswer.text), name);
  }
  // In Dutch on the Dutch page.
  const dutch = structuredData(await (await fetch(`${TEST.appUrl}/nl`)).text());
  assert.equal(dutch.find((thing) => thing["@type"] === "Service").name, "Beveiligingstest voor websites");
  assert.equal(dutch.find((thing) => thing["@type"] === "Service").inLanguage, "nl");
});

test("a shared link gets a picture in the language of the page", async () => {
  const head = (html, property) => html.match(new RegExp(`<meta (?:property|name)="${property}" content="([^"]*)"`))?.[1];
  for (const [path, locale] of [["/", "en"], ["/nl", "nl"], ["/de", "de"], ["/nl/guides", "nl"], ["/sample-report", "en"]]) {
    const html = path === "/" ? homeHtml : await (await fetch(`${TEST.appUrl}${path}`)).text();
    const image = head(html, "og:image");
    assert.ok(image?.endsWith(`/og/${locale}.png`), `${path}: ${image}`);
    assert.equal(head(html, "og:image:width"), "1200", path);
    assert.equal(head(html, "og:image:height"), "630", path);
    assert.equal(head(html, "twitter:card"), "summary_large_image", path);
    const picture = await fetch(new URL(new URL(image).pathname, TEST.appUrl));
    assert.equal(picture.status, 200, `${path}: the picture is served`);
    assert.equal(picture.headers.get("content-type"), "image/png", path);
  }
});

test("a page loads its fonts and flags from this site, and says so in its policy", async () => {
  const response = await fetch(`${TEST.appUrl}/`);
  const policy = response.headers.get("content-security-policy");
  assert.match(policy, /(^|; )default-src 'self'(;|$)/);
  assert.match(policy, /(^|; )font-src 'self' data:(;|$)/);
  assert.match(policy, /(^|; )object-src 'none'(;|$)/);
  assert.match(policy, /(^|; )frame-ancestors 'none'(;|$)/);
  assert.doesNotMatch(policy, /googleapis|gstatic|pages\.dev/);
  for (const path of ["/", "/login", "/guides", "/sample-report", "/referral", "/legal/cookies"]) {
    const html = path === "/" ? homeHtml : await (await fetch(`${TEST.appUrl}${path}`)).text();
    assert.doesNotMatch(html, /fonts\.googleapis\.com|fonts\.gstatic\.com|react-circle-flags\.pages\.dev/, path);
    assert.match(html, /<link[^>]*href="\/fonts\/v1\/fonts\.css"/, path);
  }
  for (const [file, type] of [["/fonts/v1/fonts.css", /^text\/css/], ["/fonts/v1/inter-latin.woff2", /^font\/woff2/], ["/flags/v1/nl.svg", /^image\/svg\+xml/]]) {
    const asset = await fetch(`${TEST.appUrl}${file}`);
    assert.equal(asset.status, 200, file);
    assert.match(asset.headers.get("content-type"), type, file);
    assert.equal(asset.headers.get("cache-control"), "public, max-age=31536000, immutable", file);
  }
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
  for (const path of ["/", "/sample-report", "/abuse", "/login", "/referral"]) {
    const page = textOf(await (await fetch(`${TEST.appUrl}${path}`)).text());
    assert.ok(!page.includes("—"), `em dash on ${path}`);
    assert.doesNotMatch(page, /\p{Extended_Pictographic}/u, `emoji on ${path}`);
  }
});

test("the referral programme has its terms, its cookie and its privacy entry, and the footer links them", async () => {
  // The terms are a legal document of /legal, reachable from the footer and from the overview.
  assert.match(textOf(homeHtml), /Referral terms/);
  const overview = textOf(await (await fetch(`${TEST.appUrl}/legal`)).text());
  assert.match(overview, /Referral terms/);
  assert.match(overview, /href="\/legal\/referral-terms"/);
  const terms = textOf(await (await fetch(`${TEST.appUrl}/legal/referral-terms`)).text());
  for (const pattern of [
    /Referral terms/,
    /20% of the net received revenue/,
    /excluding VAT/,
    /clean fee we keep of that test's package/,
    /20% of the clean fee/,
    /Only new customers count/,
    /12 calendar months from the first paid test/,
    /self-referral/,
    /at least €50/,
    /once a month/,
    /hmw_ref/,
  ]) {
    assert.match(terms, pattern);
  }
  // The Dutch text is the one that decides, and the page says so in Dutch.
  const dutch = textOf(await (await fetch(`${TEST.appUrl}/legal/referral-terms`, { headers: { cookie: "hmw-locale=nl" } })).text());
  for (const pattern of [/Verwijzingsvoorwaarden/, /20% van de netto ontvangen omzet/, /12 kalendermaanden/, /minstens €50/, /zelfverwijzing/]) {
    assert.match(dutch, pattern);
  }
  // The cookie statement names hmw_ref in the functional cookies; the privacy statement names the programme.
  const cookies = textOf(await (await fetch(`${TEST.appUrl}/legal/cookies`)).text());
  assert.match(cookies, /hmw_ref/);
  assert.match(cookies, /90 days/);
  assert.match(cookies, /hackmywebsite\.ai\/r\/\.\.\./);
  const privacy = textOf(await (await fetch(`${TEST.appUrl}/legal/privacy`)).text());
  assert.match(privacy, /The referral programme/);
  assert.match(privacy, /payout records/);
  for (const page of [terms, dutch, cookies, privacy]) {
    assert.ok(!page.includes("—"), "no em dash in the referral documents");
    assert.doesNotMatch(page, /\p{Extended_Pictographic}/u, "no emoji in the referral documents");
  }
});

test("the referral page tells a prospective referrer what the programme pays and how to join", async () => {
  const html = await (await fetch(`${TEST.appUrl}/referral`)).text();
  const page = textOf(html);
  // A public page of its own: its title, description and canonical address, and nothing that keeps a search engine out.
  assert.match(html, /<title>Referral programme \| hackmywebsite\.ai<\/title>/);
  assert.match(html, /<meta name="description" content="Refer a website owner to hackmywebsite\.ai and earn 20% /);
  assert.match(html, /<link rel="canonical" href="https:\/\/hackmywebsite\.ai\/referral"\/?>/);
  assert.doesNotMatch(html, /<meta name="robots" content="[^"]*noindex/);
  // The footer links it; the header deliberately has no referral entry (keep the header quiet).
  assert.match(homeHtml, /href="\/referral"/);
  assert.match(textOf(homeHtml), /Referral programme/);
  assert.doesNotMatch(homeHtml, /href="\/referral"[^>]*>Referral<\/a>/, "the header has no referral link");
  // The promise, and a mailto call to action; the page itself has no form.
  assert.match(page, /Refer a website owner\. Earn 20%\./);
  assert.match(page, /Know a business whose website should be tested\? Send them your personal link\./);
  assert.equal((html.match(/data-referral-cta/g) ?? []).length, 2, "a mailto button in the hero and in the join section");
  assert.match(html, /href="mailto:info@hackmywebsite\.ai\?subject=Referral%20programme"/);
  assert.match(html, /href="\/legal\/referral-terms"/);
  assert.match(page, /There is no form and no sign-up on this page\./);
  // The steps: the personal link, the cookie, a new customer, 12 months, and a payout from €50 by bank transfer.
  for (const pattern of [
    /hackmywebsite\.ai\/r\/<code>/,
    /hmw_ref/,
    /90 days/,
    /12 calendar months/,
    /at least €50/,
    /bank transfer/,
    /A new customer signs up and orders/,
  ]) {
    assert.match(page, pattern);
  }
  // What you earn: 20% of the price on a normal test, and 20% of the clean fee on a clean one.
  assert.match(page, /Quick scan €249 €49\.80/);
  assert.match(page, /Pentest €990 €198/);
  assert.match(page, /Deep €2,490 €498/);
  assert.match(page, /Quick scan €50 €10 €100 €20/);
  assert.match(page, /Pentest €125 €25 €170 €34/);
  assert.match(page, /Deep €275 €55 €390 €78/);
  // The rules: new customers only, one referrer per account, self-referral excluded, VAT outside the base.
  for (const pattern of [/New customers only\./, /One referrer per account\./, /Self-referral is excluded\./, /Only paid tests earn\./, /VAT is outside the base\./]) {
    assert.match(page, pattern);
  }
  // The FAQ is marked up for search engines, and its questions are the ones on the page.
  const faq = structuredData(html).find((thing) => thing["@type"] === "FAQPage");
  assert.ok(faq && faq.mainEntity.length >= 4, "the FAQ is structured data");
  for (const { name, acceptedAnswer } of faq.mainEntity) {
    assert.ok(page.includes(name), name);
    assert.ok(acceptedAnswer.text.length > 20 && !/\{[a-zA-Z]+\}/.test(acceptedAnswer.text), name);
  }
  // No em dash and no emoji on it.
  assert.ok(!page.includes("—"), "no em dash");
  assert.doesNotMatch(html, /\p{Extended_Pictographic}/u, "no emoji");

  // The Dutch page is Dutch, with the same tables in Dutch currency.
  const dutchHtml = await (await fetch(`${TEST.appUrl}/referral`, { headers: { cookie: "hmw-locale=nl" } })).text();
  const dutch = textOf(dutchHtml);
  assert.match(dutchHtml, /<title>Verwijzingsprogramma \| hackmywebsite\.ai<\/title>/);
  assert.match(dutch, /Verwijs een website-eigenaar\. Verdien 20%\./);
  assert.match(dutch, /Mail ons voor je link/);
  assert.match(dutch, /Snelle scan € 249 € 49,80/);
  assert.match(dutch, /Pentest € 990 € 198/);
  assert.match(dutch, /Deep € 2\.490 € 498/);
  assert.match(dutch, /Snelle scan € 50 € 10 € 100 € 20/);
  assert.match(dutch, /Pentest € 125 € 25 € 170 € 34/);
  assert.match(dutch, /Deep € 275 € 55 € 390 € 78/);
  for (const pattern of [/Alleen nieuwe klanten\./, /Eén verwijzer per account\./, /Zelfverwijzing is uitgesloten\./, /Alleen betaalde tests leveren iets op\./, /Btw valt buiten de grondslag\./, /minstens € 50/, /bankoverschrijving/]) {
    assert.match(dutch, pattern);
  }
  assert.match(dutchHtml, /href="\/legal\/referral-terms"/);
  for (const english of [/Refer a website owner/, /How it works/, /New customers only/, /When do I get paid/]) {
    assert.doesNotMatch(dutch, english);
  }
});

test("money and stop claims say what the code does", async () => {
  // The clean-result rule keeps a fixed amount per package: it is not one flat fee. One note under the packages names them all.
  assert.doesNotMatch(home, /flat [€$]50/i);
  assert.match(home, /\* If we find nothing, you pay only: Quick scan €50 · Pentest €125 · Deep €275\. The rest goes back to your balance\./);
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
  assert.match(dutch, /\* Vinden we niets, dan betaal je alleen: Snelle scan € 50 · Pentest € 125 · Deep € 275\./);
  assert.match(dutch, /\* Vinden we niets, dan betaal je alleen: Snelle scan € 100 · Pentest € 170 · Deep € 390\./);
  for (const english of [/Try our latest/i, /Start (with )?Elite/i, /Elite prices/i, /we keep/i, /find nothing/i]) {
    assert.doesNotMatch(dutch, english);
  }
});

test("the homepage introduces the whole team, led by the Overseer", () => {
  // The sentences themselves are held against swarm.mjs in tests/unit/home-team.test.mjs.
  for (const name of ["Mapper", "Access", "Injector", "Impact", "Frontend", "API", "Cloud", "Session", "Logic", "Overseer"]) {
    assert.match(home, new RegExp(`\\b${name}\\b`), `${name} on the homepage`);
  }
  assert.match(home, /The lead agent/);
  assert.match(home, /Repeats every high and critical finding with its own requests/);
  assert.match(home, /Only reads: it never changes anything on your site/);
  assert.match(home, /A finding it rejects never reaches your report\./);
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
