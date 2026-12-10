// The signed authorization as a document (src/lib/authorization-letter.ts) and the PDF writer under it
// (src/lib/pdf-core.ts): what the statement says, that it stays in step with the documents of /legal,
// that its words cannot change without a new version, and that the two downloads are real PDF files
// that hold the whole text and what we recorded.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { register } from "node:module";

// The app's files import each other as "@/lib/x", without an extension.
const src = new URL("../../src/", import.meta.url).href;
register(
  `data:text/javascript,${encodeURIComponent(`
    const SRC = ${JSON.stringify(src)};
    export async function resolve(specifier, context, next) {
      const target = specifier.startsWith("@/") ? SRC + specifier.slice(2) : specifier;
      try { return await next(target, context); }
      catch (error) {
        if (/^(\\.|file:)/.test(target) && !/\\.[a-z]+$/i.test(target)) return next(target + ".ts", context);
        throw error;
      }
    }
  `)}`,
  import.meta.url,
);
const { SIGNATURE_FIELDS, STATEMENT_TITLE, authorizationLetterPages, authorizationLetterPdf, authorizationRecordPdf, statementChecksum, statementPlainText, statementText } = await import(
  "../../src/lib/authorization-letter.ts"
);
const { fitText, pdfLossy, pdfText, renderPdf, textWidth, wrapText } = await import("../../src/lib/pdf-core.ts");
const { COMPANY } = await import("../../src/lib/company.ts");
const { AGREEMENT_VERSION } = await import("../../src/lib/legal/version.ts");
const { termsEn } = await import("../../src/lib/legal/terms.en.ts");
const { testingAuthorisationEn } = await import("../../src/lib/legal/testing-authorisation.en.ts");
const { STATEMENT_VERSION, VERIFICATION_VALID_DAYS, legacyStatementBody } = await import("../../src/lib/verification-core.ts");

const SUBJECT = { host: "example.com", accountEmail: "owner@example.com", reference: "hmw-verify=3f6c1a9d0b7e4c2a8f15d6e7b9a0c1d2e3f4a5b6" };
const ISSUED = new Date("2026-12-10T14:03:00Z");

// The checksum of version 3 for SUBJECT. It changes with every character of the statement.
// A new value here needs a new STATEMENT_VERSION (src/lib/verification-core.ts) with it.
const PINNED = { version: "3", checksum: "ae8cc4089a0f94193bfe12d25ce995734432088f3888acbf5aa8c5ae6c0a8204" };

const text = statementText();
const clauseText = (clause) => (typeof clause === "string" ? clause : clause.text);
const clauseItems = (clause) => (typeof clause === "string" ? [] : (clause.items ?? []));
/** Every string of the statement, with a name for the failure message. */
function* strings() {
  yield ["title", text.title];
  yield ["summary", text.summary];
  for (const [index, paragraph] of text.preamble.entries()) yield [`preamble ${index + 1}`, paragraph];
  for (const [a, article] of text.articles.entries()) {
    yield [`article ${a + 1} title`, article.title];
    for (const [c, clause] of article.clauses.entries()) {
      yield [`${a + 1}.${c + 1}`, clauseText(clause)];
      for (const item of clauseItems(clause)) yield [`${a + 1}.${c + 1} item`, item];
    }
  }
}
const whole = [...strings()].map(([, value]) => value).join("\n");
const article = (number) => text.articles[number - 1];
const articleWords = (number) => [article(number).title, ...article(number).clauses.flatMap((clause) => [clauseText(clause), ...clauseItems(clause)])].join(" ");
const squash = (value) => value.replace(/\s+/g, " ").trim();
/** The text of a PDF as one line, without the foot of each page. */
const body = (file) =>
  squash(
    pdfText(file)
      .flatMap((page) => page.split("\n"))
      .filter((line) => !/^hackmywebsite\.ai · .* Page \d+ of \d+$/.test(line) && !/^Text checksum \(SHA-256\): [0-9a-f]{64}( Initials)?$/.test(line))
      .join(" "),
  );

// ------------------------------------------------------------ the statement

test("the statement has twelve articles, in the order its own references count on", () => {
  assert.deepEqual(
    text.articles.map((entry) => entry.title),
    [
      "Parties and terms",
      "Who gives this permission",
      "The permission",
      "The Packages",
      "What a Test does not do",
      "Period of validity",
      "Why this permission is needed",
      "Hosting provider and other third parties",
      "Risks, liability and indemnity",
      "Data and record",
      "Withdrawal",
      "Final provisions",
    ],
  );
  // "article 3.3", "article 3.4 and article 5", "article 10.4", "(article 11)" and "articles 1 to 12" are named in the text.
  assert.match(clauseText(article(3).clauses[2]), /^The permission applies to Nerd, to its directors and staff/);
  assert.match(clauseText(article(3).clauses[3]), /^The permission covers/);
  assert.match(clauseText(article(10).clauses[3]), /^Nerd stores the signed document as it was received/);
  for (const [, reference] of whole.matchAll(/article (\d+[a-z]*(?:\.\d+)?)/g)) {
    // The articles of the general terms the statement names are checked below.
    if (reference === "138ab" || reference === "16" || reference === "17") continue;
    const [a, c] = reference.split(".").map(Number);
    assert.ok(article(a), `article ${reference} exists`);
    if (c) assert.ok(article(a).clauses[c - 1], `clause ${reference} exists`);
  }
});

test("the statement has no empty string, no em dash and no emoji", () => {
  for (const [name, value] of strings()) {
    assert.ok(value.trim().length > 0, `${name}: empty`);
    assert.ok(!value.includes(String.fromCharCode(0x2014)), `${name}: em dash`);
    assert.doesNotMatch(value, /\p{Extended_Pictographic}/u, `${name}: emoji`);
  }
});

test("it says who gives the permission and that they are entitled to", () => {
  const who = articleWords(2);
  assert.match(who, /the Rightful Holder is the owner or rightful holder of the Target, or has been authorised by the owner or rightful holder/);
  assert.match(who, /he or she is authorised to give this permission for the Rightful Holder and to bind the Rightful Holder/);
  assert.match(who, /Nerd confirms this permission with the Signer, through a channel Nerd finds itself, before it counts/);
  assert.match(articleWords(9), /The Signer warrants towards Nerd that he or she is authorised to sign/);
});

test("it names the company with the details the site already carries, and invents none", () => {
  assert.ok(whole.includes(`${COMPANY.name}, established in Almere, the Netherlands, registered with the Dutch Chamber of Commerce under number ${COMPANY.kvk}`));
  assert.ok(termsEn.preamble[0].includes(`established in Almere, the Netherlands, registered with the Dutch Chamber of Commerce under number ${COMPANY.kvk}`), "the same words as the general terms");
  assert.ok(whole.includes(COMPANY.email));
  // No street, no postcode and no bank account: the repository holds none.
  assert.doesNotMatch(whole, /\b\d{4} ?[A-Z]{2}\b|IBAN|straat|street/i);
});

test("it sets the scope: the host and its www form, the three packages, and what a test may do", () => {
  assert.match(articleWords(1), /Target: the exact domain name named above and its www form/);
  const packages = clauseItems(article(4).clauses[0]);
  assert.deepEqual(packages.map((item) => item.split(":")[0]), ["Quick scan", "Pentest", "Deep"]);
  // The same words as the rules of engagement on /legal, with the names of this document.
  const legalPackages = testingAuthorisationEn.articles[3].clauses.slice(0, 3).map((clause) => clause.replaceAll("Target Website", "Target"));
  assert.equal(packages[0], legalPackages[0]);
  assert.equal(packages[1], legalPackages[1]);
  assert.ok(legalPackages[2].startsWith(packages[2]), "Deep");
  assert.match(clauseText(article(4).clauses[1]), /expressly consents to the Deep test/);

  const covers = clauseItems(article(3).clauses[3]);
  const legalCovers = testingAuthorisationEn.articles[0].clauses[1].items.map((item) => item.replaceAll("Target Website", "Target"));
  assert.deepEqual(covers.slice(0, 4), legalCovers.slice(0, 4));
  assert.equal(covers.length, legalCovers.length);
  assert.deepEqual(clauseItems(article(4).clauses[2]), testingAuthorisationEn.articles[3].clauses[3].items);
});

test("it says what a test never does, in the words of the rules of engagement", () => {
  const never = clauseItems(article(5).clauses[0]);
  const legal = testingAuthorisationEn.articles[4].clauses[0].items.map((item) =>
    item.replaceAll("Target Website", "Target").replace("of the Customer or of its users", "of the Rightful Holder or of the users of the Target"),
  );
  assert.deepEqual(never, legal);
  assert.match(never[0], /no denial of service/);
  assert.match(articleWords(5), /Other subdomains, other domain names and other systems are not covered/);
  assert.match(articleWords(5), /They are not a guarantee/);
});

test("it sets the time window from the day we confirm it, with the number of days the code counts", () => {
  assert.ok(clauseText(article(6).clauses[0]).includes(`is valid for ${VERIFICATION_VALID_DAYS} days from that day`));
  assert.match(articleWords(6), /takes effect on the day Nerd confirms it with the Signer/);
  assert.match(articleWords(6), /can be ordered and started only while this permission is valid/);
  assert.match(articleWords(6), /After the period a new permission is needed/);
});

test("it says why the permission makes the test lawful, and who tells the hosting provider", () => {
  const why = articleWords(7);
  assert.match(why, /computer intrusion \(computervredebreuk\), article 138ab of the Dutch Criminal Code/);
  assert.match(why, /done with the consent of the Rightful Holder and are not unlawful towards the Rightful Holder/);
  const third = articleWords(8);
  assert.match(third, /the permission of third parties whose systems are involved in the Target, such as the hosting provider/);
  assert.match(third, /so that the test traffic is not mistaken for a real attack/);
  assert.match(third, /a recent and tested backup/);
});

test("liability and indemnity follow articles 16 and 17 of the general terms, and the risks follow article 7", () => {
  assert.match(termsEn.articles[15].title, /Liability/);
  assert.match(termsEn.articles[16].title, /Indemnity/);
  const words = articleWords(9);
  assert.match(words, /no further than article 16 of those terms provides/);
  assert.match(words, /for direct damage only, and to at most the amount paid for the Test from which the damage arose/);
  assert.match(words, /do not apply to damage that results from intent or wilful recklessness of Nerd or of its management/);
  assert.match(words, /as article 17 of the General terms and conditions provides/);
  const risks = clauseItems(article(9).clauses[0]);
  assert.deepEqual(risks, termsEn.articles[6].clauses[0].items.map((item) => item.replaceAll("Target Website", "Target")));
});

test("it covers the data, the record we keep and how the permission is withdrawn", () => {
  const data = articleWords(10);
  assert.match(data, /under the Data processing agreement of Nerd/);
  assert.match(data, /name, job title, organisation, business email address, telephone number and signature/);
  assert.match(data, /with a checksum of the file, the moment of the upload, the Account, and the IP address and the browser of the upload/);
  assert.match(data, /for the period its Privacy statement states/);
  const withdrawal = articleWords(11);
  assert.match(withdrawal, /can withdraw this permission at any moment, without giving a reason/);
  assert.match(withdrawal, /starts no new Test on it and stops a Test that is running/);
  assert.match(withdrawal, /no retroactive effect/);
  const final = articleWords(12);
  assert.match(final, /Dutch law applies/);
  assert.match(final, /District Court of Midden-Nederland/);
  assert.ok(termsEn.articles[20].clauses.join(" ").includes("District Court of Midden-Nederland"), "the court of the general terms");
});

test("it names the version of the agreement of /legal, and writes no amount", () => {
  assert.ok(clauseText(article(1).clauses[1]).includes(`At the date of issue they carry version ${AGREEMENT_VERSION}.`));
  assert.doesNotMatch(whole, /€|\beuros?\b|\bEUR\b/i);
});

// ------------------------------------------------------------- the checksum

test("the words of the statement cannot change without a new version", () => {
  assert.equal(STATEMENT_VERSION, PINNED.version, "a new version needs a new pinned checksum in this test");
  assert.equal(
    statementChecksum(SUBJECT),
    PINNED.checksum,
    "the statement changed: bump STATEMENT_VERSION in src/lib/verification-core.ts, add it to STATEMENT_VALIDITY and to admin.enums.statementValidity, and pin the new checksum here",
  );
});

test("the checksum is the SHA-256 of the plain text, and belongs to one target, account and reference", () => {
  const plain = statementPlainText(SUBJECT);
  assert.equal(statementChecksum(SUBJECT), createHash("sha256").update(plain, "utf8").digest("hex"));
  assert.match(plain, /^AUTHORISATION FOR SECURITY TESTING$/m);
  assert.match(plain, /^Target: example\.com and www\.example\.com$/m);
  assert.match(plain, /^Account: owner@example\.com$/m);
  assert.match(plain, /^Reference: hmw-verify=3f6c1a9d0b7e4c2a8f15d6e7b9a0c1d2e3f4a5b6$/m);
  assert.match(plain, new RegExp(`^Statement version: ${STATEMENT_VERSION}$`, "m"));
  for (const [name, value] of strings()) if (name !== "title" && name !== "summary") assert.ok(plain.includes(value), `${name} is part of the checksum`);
  for (const field of SIGNATURE_FIELDS) assert.ok(plain.includes(`\n${field}:`), field);
  // The date of issue is not part of it: staff work the checksum out again from the request alone.
  assert.doesNotMatch(plain, /Date of issue/);

  const others = [
    { ...SUBJECT, host: "example.org" },
    { ...SUBJECT, accountEmail: "other@example.com" },
    { ...SUBJECT, reference: "hmw-verify=0000000000000000000000000000000000000000" },
  ];
  for (const other of others) assert.notEqual(statementChecksum(other), statementChecksum(SUBJECT));
});

test("the text files of versions 1 and 2 had no checksum, and an unknown version has none", () => {
  for (const version of ["1", "2", "4", ""]) assert.equal(statementChecksum(SUBJECT, version), null, `version "${version}"`);
});

// ------------------------------------------------------ the PDF to be signed

const letter = authorizationLetterPdf({ ...SUBJECT, date: ISSUED });
const letterPages = pdfText(letter);

test("the statement to sign is a PDF file whose cross-reference table points at its objects", () => {
  const file = Buffer.from(letter).toString("latin1");
  assert.ok(file.startsWith("%PDF-1.4\n"));
  assert.ok(file.endsWith("%%EOF\n"));
  assert.ok(/^[\x0a\x20-\x7e]*$/.test(file), "plain ASCII: an offset in the file is an index in the string");
  const start = Number(file.match(/startxref\n(\d+)\n%%EOF/)[1]);
  assert.ok(file.slice(start).startsWith("xref\n"));
  const entries = [...file.slice(start).matchAll(/^(\d{10}) 00000 n $/gm)].map((match) => Number(match[1]));
  assert.ok(entries.length >= 8);
  entries.forEach((offset, index) => assert.ok(file.slice(offset).startsWith(`${index + 1} 0 obj\n`), `object ${index + 1}`));
  for (const stream of file.matchAll(/<< \/Length (\d+) >>\nstream\n([\s\S]*?)\nendstream/g)) assert.equal(stream[2].length, Number(stream[1]));
  assert.equal(Number(file.match(/\/Type \/Pages .*\/Count (\d+)/)[1]), letterPages.length);
  assert.equal(authorizationLetterPages({ ...SUBJECT, date: ISSUED }), letterPages.length);
  assert.ok(file.includes("/BaseFont /Helvetica /Encoding /WinAnsiEncoding"));
  assert.ok(file.includes("/Title (Authorisation for security testing: example.com)"));
  assert.ok(file.includes("/CreationDate (D:20261210140300Z)"));
  // The same input gives the same file, byte for byte.
  assert.deepEqual(authorizationLetterPdf({ ...SUBJECT, date: ISSUED }), letter);
});

test("its first page holds everything that says what is signed, and the lines to sign on", () => {
  const first = letterPages[0];
  assert.match(first, new RegExp(`^${STATEMENT_TITLE}$`, "m"));
  assert.match(first, /^Target: example\.com and www\.example\.com$/m);
  assert.match(first, /^Account: owner@example\.com$/m);
  assert.match(first, /^Reference: hmw-verify=3f6c1a9d0b7e4c2a8f15d6e7b9a0c1d2e3f4a5b6$/m);
  assert.match(first, /^Date of issue: 2026-12-10$/m);
  // Staff look for this line (admin.verifications.review.document.versionLine).
  assert.match(first, new RegExp(`^Statement version: ${STATEMENT_VERSION}$`, "m"));
  for (const field of SIGNATURE_FIELDS) assert.match(first, new RegExp(`^${field}:$`, "m"), field);
  assert.match(squash(first), /The Signer has read this document in full, including articles 1 to 12 on the following pages/);
  assert.equal(text.articles.length, 12);
  assert.doesNotMatch(first, /^1\. Parties and terms$/m, "the articles start on the second page");
  assert.match(letterPages[1], /^1\. Parties and terms$/m);
});

test("every page carries the checksum of the text, the version, the host, its number and a place for initials", () => {
  const checksum = statementChecksum(SUBJECT);
  assert.ok(letterPages.length >= 3 && letterPages.length <= 6, `${letterPages.length} pages`);
  letterPages.forEach((page, index) => {
    assert.ok(page.includes(`Text checksum (SHA-256): ${checksum} Initials`), `page ${index + 1}: checksum`);
    assert.ok(page.includes(`hackmywebsite.ai · ${STATEMENT_TITLE} · example.com · version ${STATEMENT_VERSION} Page ${index + 1} of ${letterPages.length}`), `page ${index + 1}: foot`);
  });
});

test("the PDF holds the whole statement: every article, clause and list item", () => {
  const words = body(letter);
  for (const [name, value] of strings()) assert.ok(words.includes(squash(value)), `${name} is in the PDF`);
  text.articles.forEach((entry, a) => {
    assert.ok(words.includes(`${a + 1}. ${entry.title}`), `the title of article ${a + 1}`);
    entry.clauses.forEach((clause, c) => assert.ok(words.includes(`${a + 1}.${c + 1} ${squash(clauseText(clause))}`), `clause ${a + 1}.${c + 1} with its number`));
  });
});

// ------------------------------------------------------------- the record

const RECORD = {
  ...SUBJECT,
  requestId: "cmb4x9k2p0001qz8h3v7n5t1a",
  version: "3",
  state: "approved",
  signer: { name: "Zoë de Vries", title: "Chief Technology Officer", organisation: "Example Trading B.V.", email: "zoe@example.com", phone: "+31 20 123 4567" },
  document: { fileName: "signed (final).pdf", contentType: "application/pdf", bytes: 482133, sha256: "9b74c9897bac770ffc029102a200c5de1f0d3a2e6a5b4c3d2e1f0a9b8c7d6e5f" },
  submittedAt: new Date("2026-12-10T15:20:11Z"),
  ip: "203.0.113.45",
  userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
  decidedAt: new Date("2026-12-11T09:14:00Z"),
  channel: "Phone call to a published number of the organisation",
  reason: null,
  validUntil: new Date("2027-03-11T09:14:00Z"),
  endedAt: null,
  generatedAt: new Date("2026-12-12T08:00:00Z"),
};

test("the record of an approved request holds the signing evidence and the whole statement", () => {
  const file = authorizationRecordPdf(RECORD);
  const pages = pdfText(file);
  const first = pages[0];
  assert.match(first, /^Record of a signed authorisation$/m);
  assert.match(first, /^Target: example\.com and www\.example\.com$/m);
  assert.match(first, /^Account: owner@example\.com$/m);
  assert.match(first, /^Statement version: 3$/m);
  assert.match(first, new RegExp(`^Text checksum \\(SHA-256\\): ${statementChecksum(SUBJECT)}$`, "m"));
  assert.match(first, /^Request: cmb4x9k2p0001qz8h3v7n5t1a$/m);
  assert.match(first, /^Status: Confirmed with the signer on 2026-12-11 09:14 UTC\. Valid until 2027-03-11\.$/m);
  assert.match(first, /^Record made: 2026-12-12 08:00 UTC$/m);
  // Who signed, as typed at the upload.
  assert.match(first, /^Name: Zoë de Vries$/m);
  assert.match(first, /^Job title: Chief Technology Officer$/m);
  assert.match(first, /^Organisation: Example Trading B\.V\.$/m);
  assert.match(first, /^Business email: zoe@example\.com$/m);
  assert.match(first, /^Phone: \+31 20 123 4567$/m);
  // The file, its fingerprint, and when and from where it came. Brackets in a name survive.
  assert.match(first, /^File: signed \(final\)\.pdf \(application\/pdf, 471 KB\)$/m);
  assert.match(first, /^SHA-256 of the file: 9b74c9897bac770ffc029102a200c5de1f0d3a2e6a5b4c3d2e1f0a9b8c7d6e5f$/m);
  assert.match(first, /^Received: 2026-12-10 15:20 UTC$/m);
  assert.match(first, /^Uploaded by: the account owner@example\.com$/m);
  assert.match(first, /^IP address: 203\.0\.113\.45$/m);
  assert.match(first, /^Browser: Mozilla\/5\.0 \(Windows NT 10\.0; Win64; x64\)$/m);
  // The check.
  assert.match(first, /^Outcome: Accepted$/m);
  assert.match(first, /^Contact with the signer: Phone call to a published number of the organisation$/m);
  assert.match(first, /^Valid until: 2027-03-11$/m);
  assert.doesNotMatch(first, /cannot be shown/, "every letter of these details is in the font");

  const words = body(file);
  for (const [name, value] of strings()) assert.ok(words.includes(squash(value)), `${name} is in the record`);
  assert.doesNotMatch(pages.join("\n"), /^Signature:$/m, "a record has no line to sign on");
  pages.forEach((page, index) => assert.ok(page.includes(`request cmb4x9k2p0001qz8h3v7n5t1a Page ${index + 1} of ${pages.length}`), `page ${index + 1}`));
});

test("the record says what a request is waiting for, why it was refused, or that it ended", () => {
  const open = pdfText(authorizationRecordPdf({ ...RECORD, state: "open", decidedAt: null, channel: null, validUntil: null }))[0];
  assert.match(open, /^Status: Waiting for the check by hackmywebsite\.ai\. It does not count yet\.$/m);
  assert.doesNotMatch(open, /^Outcome:/m);

  const refused = pdfText(
    authorizationRecordPdf({ ...RECORD, state: "rejected", channel: "No contact: the document itself was not acceptable", reason: "The document names another domain.", validUntil: null }),
  )[0];
  assert.match(refused, /^Status: Not accepted on 2026-12-11 09:14 UTC\. It does not count\.$/m);
  assert.match(refused, /^Outcome: Not accepted$/m);
  assert.match(refused, /^Reason: The document names another domain\.$/m);
  assert.doesNotMatch(refused, /^Valid until:/m);

  const closed = pdfText(authorizationRecordPdf({ ...RECORD, state: "closed", channel: null, validUntil: null }))[0];
  assert.match(closed, /^Status: Closed without a decision on 2026-12-11 09:14 UTC\. It does not count\.$/m);

  const ended = pdfText(authorizationRecordPdf({ ...RECORD, endedAt: new Date("2026-12-20T10:00:00Z") }))[0];
  assert.ok(squash(ended).includes("Status: Confirmed with the signer on 2026-12-11 09:14 UTC. Valid until 2027-03-11. Ended early on 2026-12-20 10:00 UTC. Record made:"));
  assert.match(ended, /^Ended early: 2026-12-20 10:00 UTC$/m);

  const unknown = pdfText(authorizationRecordPdf({ ...RECORD, state: "open", decidedAt: null, channel: null, validUntil: null, ip: null, userAgent: null }))[0];
  assert.match(unknown, /^IP address: not recorded$/m);
  assert.match(unknown, /^Browser: not recorded$/m);
});

test("the record of a request from before version 3 quotes the words of its own version, without a checksum", () => {
  for (const version of ["1", "2"]) {
    const file = authorizationRecordPdf({ ...RECORD, version });
    const words = body(file);
    assert.ok(words.includes(`Statement version: ${version}`));
    assert.ok(words.includes(squash(legacyStatementBody(version))), `the words of version ${version}`);
    assert.doesNotMatch(words, /Text checksum/);
    assert.doesNotMatch(words, /Parties and terms/, "not the articles of today");
  }
});

// ----------------------------------------------------------- the PDF writer

const page = (blocks) => ({
  title: "Test",
  subject: "Test",
  author: "Test",
  createdAt: ISSUED,
  language: "en",
  brand: { name: "hackmywebsite", accent: ".ai", right: "Test" },
  footer: { line: "Test" },
  blocks,
});

test("widths are those of the standard fonts, and lines break on words", () => {
  // H 722, e 556, l 222, l 222, o 556 in Helvetica: 2278 thousandths of the size.
  assert.equal(textWidth("Hello", "regular", 10), 22.78);
  assert.equal(textWidth("Hello", "mono", 10), 30);
  assert.ok(textWidth("Hello", "bold", 10) > textWidth("Hello", "regular", 10));
  const lines = wrapText("one two three four five six seven eight nine ten", "regular", 10, 80);
  assert.ok(lines.length > 2);
  for (const line of lines) assert.ok(textWidth(line, "regular", 10) <= 80, line);
  assert.equal(lines.join(" "), "one two three four five six seven eight nine ten");
  // A word that is longer than a line is cut, not lost.
  const cut = wrapText("a".repeat(200), "mono", 10, 120);
  assert.ok(cut.length > 1);
  assert.equal(cut.join(""), "a".repeat(200));
  for (const line of cut) assert.ok(textWidth(line, "mono", 10) <= 120);
});

test("the longest domain name keeps the signature on the first page, and its footer never runs into the page number", () => {
  assert.equal(fitText("short", "regular", 7.5, 100), "short");
  const cut = fitText("word ".repeat(60), "regular", 7.5, 200);
  assert.ok(cut.endsWith("..."));
  assert.ok(textWidth(cut, "regular", 7.5) <= 200);

  const host = `${("a".repeat(20) + ".").repeat(11)}example.com`;
  const pages = pdfText(authorizationLetterPdf({ ...SUBJECT, host, accountEmail: `someone.with.a.long.name@${host}`, date: ISSUED }));
  assert.match(pages[0], /^Signature:$/m);
  // The body names the whole host, cut over lines; the footer gives up its end.
  assert.ok(pages[0].replace(/\s+/g, "").includes(`Target:${host}andwww.${host}`));
  for (const [index, page] of pages.entries()) {
    const foot = page.split("\n").find((line) => line.startsWith("hackmywebsite.ai · Authorisation for security testing"));
    assert.ok(foot.endsWith(`... Page ${index + 1} of ${pages.length}`), foot);
    assert.match(page, /^Text checksum \(SHA-256\): [0-9a-f]{64}/m);
  }
});

test("brackets, backslashes and accented letters come back as they went in", () => {
  const file = renderPdf(page([{ kind: "paragraph", text: "A (b) [c] \\ d: café, Zoë, naïve, Müller, 50% · done" }]));
  assert.ok(pdfText(file)[0].includes("A (b) [c] \\ d: café, Zoë, naïve, Müller, 50% · done"));
  assert.equal(pdfLossy("café Zoë Müller"), false);
});

test("a letter the fonts do not hold becomes its plain letter, another script a question mark, and both are reported", () => {
  assert.equal(pdfLossy("Świątek"), true);
  assert.equal(pdfLossy("Иван"), true);
  const text = pdfText(renderPdf(page([{ kind: "paragraph", text: "Świątek Łódź Иван" }])))[0];
  assert.ok(text.includes("Swiatek Lódz ????"), text);
  const record = pdfText(authorizationRecordPdf({ ...RECORD, signer: { ...RECORD.signer, name: "Agnieszka Świątek" } }))[0];
  assert.match(record, /^Name: Agnieszka Swiatek$/m);
  assert.match(squash(record), /Some letters in the details above cannot be shown in this document and were replaced\./);
});

test("a long document runs over several pages, and a block to sign is never split", () => {
  const paragraphs = Array.from({ length: 60 }, (_, index) => ({ kind: "clause", number: `1.${index + 1}`, text: `Clause ${index + 1}. ${"word ".repeat(40).trim()}` }));
  const fields = { kind: "fields", intro: "Sign here:", rows: [{ label: "Name:" }, { label: "Signature:", tall: true }] };
  const pages = pdfText(renderPdf(page([...paragraphs, fields])));
  assert.ok(pages.length > 3);
  const all = pages.join("\n");
  for (let index = 1; index <= 60; index += 1) assert.ok(all.includes(`Clause ${index}. word`), `clause ${index}`);
  const signing = pages.filter((entry) => /Sign here:/.test(entry));
  assert.equal(signing.length, 1);
  assert.match(signing[0], /^Name:$/m);
  assert.match(signing[0], /^Signature:$/m);
});
