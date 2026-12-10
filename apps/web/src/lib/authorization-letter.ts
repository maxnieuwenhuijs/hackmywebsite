// The signed authorization (D6) as a document: the statement a signer puts a name to, and the
// record of it once it has been uploaded. Both are PDF files (src/lib/pdf-core.ts).
//
// The statement is what makes a test lawful when control over a host cannot be shown with a DNS
// record, a file, a meta tag or a role mailbox, and often the signer is not our customer: an
// agency orders the test, its client signs. So the document stands on its own. It says who gives
// the permission, for which host, what a test may and may not do, for how long, what the risks
// are, what Nerd is liable for towards the signer, and how the permission is withdrawn. It follows
// the documents of /legal (src/lib/legal) article by article where they say the same thing.
//
// The words are English, like every document staff have to check (messages/README.md), and the
// standard fonts of a PDF hold Latin letters only.
//
// Change a single character of the statement and you must bump STATEMENT_VERSION
// (src/lib/verification-core.ts): a signer agrees to exact words, and a request keeps the version
// it was signed under. tests/unit/authorization-letter.test.mjs pins the checksum of the current
// version and fails when the words change without a new version. The text names the version of
// the agreement of /legal, so a new AGREEMENT_VERSION is a new statement too.
//
// This is a draft: no lawyer has reviewed it yet.

import { createHash } from "node:crypto";
import { COMPANY } from "@/lib/company";
import type { Clause, LegalText } from "@/lib/legal/types";
import { AGREEMENT_VERSION } from "@/lib/legal/version";
import { pageCount, pdfLossy, renderPdf, type PdfBlock, type PdfDocument } from "@/lib/pdf-core";
import { STATEMENT_VERSION, VERIFICATION_VALID_DAYS, legacyStatementBody, statementVersionOf, type SignerFields } from "@/lib/verification-core";

const SITE = "hackmywebsite.ai";

/** What one statement is about. The same three values always give the same text and the same checksum. */
export type StatementSubject = { host: string; accountEmail: string; reference: string };

/** What the signer fills in by hand on the first page, in this order. The upload form asks for the first five again. */
export const SIGNATURE_FIELDS = ["Name", "Job title", "Organisation", "Business email", "Phone", "Place and date", "Signature"] as const;

// The signature stands on the first page, with everything that says what is signed: the target, the
// account, the reference, the version and, in the foot, the checksum of the whole text. A photo of
// that one page is then enough to tell which words were signed. The articles follow it.
const SIGNATURE_INTRO =
  "The Signer has read this document in full, including articles 1 to 12 on the following pages, which are part of it. The Signer declares what article 2 states and gives the permission of article 3, for the Rightful Holder named here:";

/** The name of the document, as its first line and in the foot of every page. */
export const STATEMENT_TITLE = "Authorisation for security testing";

/**
 * The statement of the current version. Its shape is the one of the documents of /legal: a
 * preamble and numbered articles of numbered clauses, so "article 9.3" is one place.
 */
export function statementText(): LegalText {
  return {
    title: STATEMENT_TITLE,
    summary: "Written permission of the rightful holder of a website to have its security tested.",
    preamble: [
      `A security test is an attack on a website, carried out with permission. Without that permission it is a criminal offence. With this document the rightful holder of the website named above gives that permission in writing, to ${COMPANY.name} and for the account named above.`,
      `Read it in full before you sign. It allows real attack attempts on the website, it limits what ${COMPANY.name} is liable for, and it can be withdrawn at any moment (article 11).`,
    ],
    articles: [
      {
        title: "Parties and terms",
        clauses: [
          {
            text: "In this document:",
            items: [
              `Nerd: ${COMPANY.name}, established in Almere, the Netherlands, registered with the Dutch Chamber of Commerce under number ${COMPANY.kvk}, which offers the service ${SITE}.`,
              "Signer: the person who signs this document.",
              "Rightful Holder: the organisation or person named as organisation on the first page, for whom the Signer signs.",
              `Account: the account at ${SITE} named above. Account Holder: the person or organisation that uses it. That can be the Rightful Holder itself or another party, such as an agency or a developer.`,
              "Target: the exact domain name named above and its www form, with all pages, functions, interfaces and files that can be reached at that address.",
              "Test: a security test of the Target that the Account Holder orders from Nerd. Package: one of the kinds of Tests Nerd offers. Agents: the automated systems, driven by artificial intelligence, with which Nerd runs a Test. Report: the account of the findings of a Test.",
              `Portal: the secured environment on ${SITE} in which the Account Holder orders, follows and stops Tests and receives Reports.`,
            ],
          },
          `This document is the written authorisation that the Testing authorisation and rules of engagement and the Acceptable use policy of Nerd ask for. Those documents, the General terms and conditions and the Data processing agreement of Nerd are published at ${SITE}/legal. At the date of issue they carry version ${AGREEMENT_VERSION}.`,
        ],
      },
      {
        title: "Who gives this permission",
        clauses: [
          "The Signer declares that the Rightful Holder is the owner or rightful holder of the Target, or has been authorised by the owner or rightful holder to give this permission.",
          "The Signer declares that he or she is authorised to give this permission for the Rightful Holder and to bind the Rightful Holder to this document.",
          "The Signer declares that the details filled in on the first page are correct, and that he or she can be reached at the business email address and the telephone number stated there.",
          "Nerd confirms this permission with the Signer, through a channel Nerd finds itself, before it counts. Nerd may ask for additional proof and may refuse this permission as long as that proof is missing.",
        ],
      },
      {
        title: "The permission",
        clauses: [
          "The Rightful Holder gives Nerd permission to test the security of the Target with Agents, every time the Account Holder orders a Test while this permission is valid, within the limits of this document.",
          "The Rightful Holder allows the Account Holder to order those Tests, to follow and to stop them in the Portal, and to receive the Reports.",
          "The permission applies to Nerd, to its directors and staff, to the Agents and to the third parties Nerd engages for a Test.",
          {
            text: "The permission covers, in so far as the Package allows it:",
            items: [
              "approaching and mapping the Target, including parts that are not meant for the public;",
              "trying to circumvent, mislead or break security measures, such as sign-in, access control and input validation;",
              "using a vulnerability that has been found, in so far as needed to show that it exists and what its consequences are;",
              "viewing and recording data, in so far as needed as evidence of a finding;",
              "creating, changing and removing own test objects, in a Deep test only.",
            ],
          },
        ],
      },
      {
        title: "The Packages",
        clauses: [
          {
            text: "A Test is run in the Package the Account Holder chooses when ordering. This permission covers these Packages:",
            items: [
              "Quick scan: the Agents map the pages, routes and interfaces of the Target and run light checks of access control and input handling. They send read-only requests only. Nothing is exploited and nothing on the Target is changed.",
              "Pentest: the Agents actively test the access control, input handling, sessions, interfaces and business logic of the Target. Among other things they try to gain access to what should be shielded, to enter commands or code where data is expected, and to forge sessions and tokens. They send no requests that are meant to change stored data.",
              "Deep: as the Pentest. In addition the Agents may demonstrate the consequences of a vulnerability on test objects they create themselves. They change only those own test objects and revert the changes.",
            ],
          },
          "The Rightful Holder expressly consents to the Deep test, in which the Agents create, change and remove their own test objects on the Target. The Account Holder confirms that consent again with every order of a Deep test.",
          {
            text: "In every Package the Agents may, within the limits of that Package, among other things:",
            items: [
              "use automated tools that detect known vulnerabilities;",
              "send requests with altered, forged or unexpected content;",
              "look for files, backups, settings and administration pages that should not be public;",
              "test the sign-in with a limited number of attempts, without deliberately locking accounts;",
              "check the settings of the domain name and of email.",
            ],
          },
          `What a Package includes exactly is stated on ${SITE} at the moment of ordering. A Package that is added or widened after the date of issue falls under this permission only in so far as it stays within article 3.4 and article 5.`,
        ],
      },
      {
        title: "What a Test does not do",
        clauses: [
          {
            text: "Nerd instructs the Agents never to do the following:",
            items: [
              "make the Target unreachable or overload it: no denial of service and no volume tests;",
              "change or delete existing data of the Rightful Holder or of the users of the Target;",
              "retrieve more data than is needed to demonstrate a finding, or use data for anything other than the Test;",
              "mislead people, such as with phishing or other forms of social engineering;",
              "attack visitors or users of the Target or leave malicious code behind for them;",
              "leave lasting access, back doors or other malicious software behind;",
              "attack systems that fall outside the Target.",
            ],
          },
          "Other subdomains, other domain names and other systems are not covered by this permission. A website often loads parts from other addresses and passes requests on to systems behind it. The Agents may fetch such parts as a visitor's browser does and may record what they see in doing so. A request to the Target may be passed on by the Target itself to another system. This permission also covers those connected systems, in so far as they serve the Target.",
          "These instructions describe how Nerd sets up a Test. They are not a guarantee. The Agents are autonomous systems based on artificial intelligence, and Nerd cannot guarantee that an Agent keeps to every instruction in every situation.",
        ],
      },
      {
        title: "Period of validity",
        clauses: [
          `This permission takes effect on the day Nerd confirms it with the Signer and is valid for ${VERIFICATION_VALID_DAYS} days from that day, unless it is withdrawn earlier (article 11).`,
          "The Account Holder chooses the moment of every Test within that period. A Test can be ordered and started only while this permission is valid. A Test that started in time may be finished after the period, including the verification of findings.",
          `Nerd records the start and the end of every Test. The traffic of a Test comes from the scanner addresses Nerd publishes at ${SITE}/abuse and can be recognised by the name of the scanner in every request.`,
          "After the period a new permission is needed.",
        ],
      },
      {
        title: "Why this permission is needed",
        clauses: [
          "Whoever intentionally and without right enters a computer system or a part of it commits a criminal offence under Dutch law: computer intrusion (computervredebreuk), article 138ab of the Dutch Criminal Code. Other acts of a Test, such as copying data or changing it, can be criminal offences as well when they are done without right.",
          "This permission is what gives Nerd that right. Acts that fall within this permission are done with the consent of the Rightful Holder and are not unlawful towards the Rightful Holder.",
          "The Rightful Holder does not hold Nerd, the persons of article 3.3 and the Account Holder liable for those acts and does not report them to the police.",
          "The Target may be hosted or used outside the Netherlands, and the law of another country can then apply as well. The Rightful Holder gives this permission wherever the Target is hosted, and checks whether that law asks for more.",
        ],
      },
      {
        title: "Hosting provider and other third parties",
        clauses: [
          "The Rightful Holder arranges, at its own expense and risk, the permission of third parties whose systems are involved in the Target, such as the hosting provider, the cloud supplier, the content delivery network and suppliers of connected services, in so far as their terms require that permission for a security test.",
          {
            text: "Before a Test the Rightful Holder arranges, together with the Account Holder:",
            items: [
              "informing those inside and outside its organisation who need to know of the Test, such as its administrators, its security team and its hosting provider, so that the test traffic is not mistaken for a real attack;",
              "a recent and tested backup of the Target and the data on it, and a way to restore the Target;",
              "a moment at which a disruption of the Target is acceptable;",
              "someone who can be reached during the Test and can stop it.",
            ],
          },
          "Nerd has a contact point for third parties who notice traffic from its scanner. Nerd may show a reporter, a hosting provider and competent authorities that a Test was permitted. For that purpose Nerd may share this document, the domain name, the time of the Test and the record of article 10.4, with the details of the Signer and of the Account in so far as needed.",
        ],
      },
      {
        title: "Risks, liability and indemnity",
        clauses: [
          {
            text: "A Test is a controlled attack and is never without risk, not even in a Package that only reads. The Rightful Holder knows and accepts that a Test may lead to, among other things:",
            items: [
              "delay, error messages or unavailability of the Target or of systems connected to it;",
              "alerts and alarms in security and monitoring systems and full log files;",
              "blocked accounts or addresses, and messages the Target itself sends, such as emails or notifications;",
              "test data left behind on the Target, and change or loss of data;",
              "confidential data, including personal data, becoming visible to the Agents.",
            ],
          },
          "These risks are not for Nerd's account. Nerd advises having a test environment tested that is the same as the real website, where that is possible.",
          "Nerd runs a Test under its General terms and conditions, which apply between Nerd and the Account Holder. Towards the Rightful Holder Nerd is liable no further than article 16 of those terms provides towards a customer: for direct damage only, and to at most the amount paid for the Test from which the damage arose. Nerd is not liable for other damage, such as consequential damage, lost turnover or profit, damage through business interruption, reputational damage, loss, alteration or corruption of data and the costs of restoring the Target.",
          "These limits do not apply to damage that results from intent or wilful recklessness of Nerd or of its management.",
          "The Rightful Holder indemnifies Nerd and its directors, staff and auxiliary persons against claims of third parties connected with a Test run within this permission, as article 17 of the General terms and conditions provides for a customer, in particular where the Rightful Holder was not entitled to give this permission or a required permission of a third party was missing.",
          "The Signer warrants towards Nerd that he or she is authorised to sign this document, and is liable in person for the damage Nerd suffers if that authority is missing.",
        ],
      },
      {
        title: "Data and record",
        clauses: [
          "The findings of a Test and the Report are confidential. Nerd delivers them to the Account Holder. The Rightful Holder agrees to that.",
          "The Agents may come across personal data on the Target. Nerd processes that data only in so far as needed to demonstrate a finding, on the instructions of the Account Holder and under the Data processing agreement of Nerd. The Rightful Holder declares that it may have that data processed for a Test.",
          "Nerd processes the personal data of the Signer in this document (name, job title, organisation, business email address, telephone number and signature) to check this permission and to be able to prove it, as the Privacy statement of Nerd describes.",
          "Nerd stores the signed document as it was received, with a checksum of the file, the moment of the upload, the Account, and the IP address and the browser of the upload. Nerd also records when and through which channel it confirmed this permission with the Signer.",
          "Nerd keeps this record for the period its Privacy statement states, also after the Account has been deleted. Nerd's record provides full proof of the permission given, unless the Rightful Holder proves otherwise.",
        ],
      },
      {
        title: "Withdrawal",
        clauses: [
          `The Rightful Holder can withdraw this permission at any moment, without giving a reason, by an email to ${COMPANY.email} that names the Target and the reference of this document.`,
          `Nerd then ends this permission as quickly as is reasonably possible, starts no new Test on it and stops a Test that is running. The Account Holder can also stop a running Test in the Portal at any moment. If a Test must stop at once, the Rightful Holder uses the email address and the telephone number at ${SITE}/abuse.`,
          "The withdrawal has no retroactive effect: what was done until Nerd has processed it remains covered by this permission.",
          "Nerd may end this permission itself, for instance when it doubts whether the Signer was entitled to give it.",
        ],
      },
      {
        title: "Final provisions",
        clauses: [
          "Dutch law applies to this document and to everything connected with it.",
          "Disputes are put before the District Court of Midden-Nederland, the Netherlands, unless mandatory law designates another court.",
          "If a provision of this document is void or is annulled, the other provisions continue to apply.",
          "This document does not make the Rightful Holder a customer of Nerd and does not oblige the Rightful Holder to pay anything to Nerd. A Test is paid for by the Account Holder.",
          "Only the complete and unchanged text of this version counts. Nerd rejects a document in which text has been removed, added or changed. The checksum at the foot of every page belongs to this text, for this Target, this Account and this reference.",
        ],
      },
    ],
  };
}

// ------------------------------------------------------------------ checksum

/** The lines at the top of a statement that say what it is about. The date of issue is not one of them. */
function subjectLines(subject: StatementSubject, version: string): Array<{ label: string; value: string; mono?: boolean }> {
  return [
    { label: "Target:", value: `${subject.host} and www.${subject.host}` },
    { label: "Account:", value: subject.accountEmail },
    { label: "Reference:", value: subject.reference, mono: true },
    { label: "Statement version:", value: version },
  ];
}

const letter = (index: number) => String.fromCharCode(97 + index);

/** The words of a clause, with the items of its list. Statements have no tables. */
function clauseParts(clause: Clause): { text: string; items: string[] } {
  if (typeof clause === "string") return { text: clause, items: [] };
  return { text: clause.text, items: "items" in clause ? clause.items : [] };
}

/**
 * The current statement for one target as plain text: every word a signer agrees to, one clause a
 * line. This is what the checksum is taken of. The date of issue is left out on purpose, so staff
 * can work out the checksum of a request again from what the request holds.
 */
export function statementPlainText(subject: StatementSubject): string {
  const text = statementText();
  const lines = [text.title.toUpperCase(), ...subjectLines(subject, STATEMENT_VERSION).map((row) => `${row.label} ${row.value}`), ""];
  lines.push(...(text.preamble ?? []), "");
  lines.push(SIGNATURE_INTRO, ...SIGNATURE_FIELDS.map((field) => `${field}:`));
  text.articles.forEach((article, a) => {
    lines.push("", `${a + 1}. ${article.title}`);
    article.clauses.forEach((clause, c) => {
      const parts = clauseParts(clause);
      lines.push(`${a + 1}.${c + 1} ${parts.text}`);
      parts.items.forEach((item, i) => lines.push(`${letter(i)}. ${item}`));
    });
  });
  return lines.join("\n");
}

/**
 * The SHA-256 of the statement for one target, account and reference, printed at the foot of every
 * page. Null for the versions that were a text file: those carried no checksum. A request signed
 * under an older version of today's document has none we can still work out either.
 */
export function statementChecksum(subject: StatementSubject, version: string = STATEMENT_VERSION): string | null {
  if (version !== STATEMENT_VERSION) return null;
  return createHash("sha256").update(statementPlainText(subject), "utf8").digest("hex");
}

// -------------------------------------------------------------------- blocks

function articleBlocks(text: LegalText): PdfBlock[] {
  const blocks: PdfBlock[] = [];
  text.articles.forEach((article, a) => {
    blocks.push({ kind: "heading", text: `${a + 1}. ${article.title}` });
    article.clauses.forEach((clause, c) => {
      const parts = clauseParts(clause);
      blocks.push({ kind: "clause", number: `${a + 1}.${c + 1}`, text: parts.text });
      parts.items.forEach((item, i) => blocks.push({ kind: "item", marker: `${letter(i)}.`, text: item }));
    });
  });
  return blocks;
}

const BRAND = { name: "hackmywebsite", accent: ".ai", right: `${COMPANY.name} · Chamber of Commerce ${COMPANY.kvk}` };
const AUTHOR = `${COMPANY.name} (${SITE})`;

const day = (date: Date) => date.toISOString().slice(0, 10);
/** A moment as "2026-12-10 14:03 UTC": a record names the time zone. */
const moment = (date: Date) => `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;

// ---------------------------------------------------------------- to sign

export type LetterInput = StatementSubject & { date: Date };

function letterDocument(input: LetterInput): PdfDocument {
  const text = statementText();
  const checksum = statementChecksum(input) ?? "";
  const facts = subjectLines(input, STATEMENT_VERSION);
  return {
    title: `${text.title}: ${input.host}`,
    subject: text.summary,
    author: AUTHOR,
    createdAt: input.date,
    language: "en",
    brand: BRAND,
    footer: {
      line: `${SITE} · ${text.title} · ${input.host} · version ${STATEMENT_VERSION}`,
      mono: `Text checksum (SHA-256): ${checksum}`,
      initials: "Initials",
    },
    blocks: [
      { kind: "title", text: text.title, sub: text.summary },
      // The date of issue stands between the reference and the version, where the text file had it.
      { kind: "facts", rows: [...facts.slice(0, 3), { label: "Date of issue:", value: day(input.date) }, ...facts.slice(3)] },
      ...(text.preamble ?? []).map((paragraph): PdfBlock => ({ kind: "paragraph", text: paragraph })),
      { kind: "space", height: 10 },
      { kind: "fields", intro: SIGNATURE_INTRO, rows: SIGNATURE_FIELDS.map((label) => ({ label: `${label}:`, tall: label === "Signature" })) },
      { kind: "pageBreak" },
      ...articleBlocks(text),
    ],
  };
}

/** The statement to print and sign, for one domain of an account. */
export function authorizationLetterPdf(input: LetterInput): Uint8Array {
  return renderPdf(letterDocument(input));
}

/** The number of pages of the statement to sign. */
export function authorizationLetterPages(input: LetterInput): number {
  return pageCount(letterDocument(input));
}

// ----------------------------------------------------------------- record

export type AuthorizationRecord = StatementSubject & {
  /** The id of the request: what staff look it up by. */
  requestId: string;
  /** The version the request was signed under. */
  version: string;
  /** "closed": ended without a decision, for instance because the domain was removed. */
  state: "open" | "approved" | "rejected" | "closed";
  signer: SignerFields;
  document: { fileName: string; contentType: string; bytes: number; sha256: string };
  /** The upload: when, and the address and browser it came from. */
  submittedAt: Date;
  ip: string | null;
  userAgent: string | null;
  /** When staff decided, or when the request closed. */
  decidedAt: Date | null;
  /** How staff reached the signer, in words. Never who decided or what they noted: that is ours. */
  channel: string | null;
  /** Why the document was not accepted. The customer was told the same. */
  reason: string | null;
  /** Until when an approval counts, and when it was ended early. */
  validUntil: Date | null;
  endedAt: Date | null;
  /** The moment this record is made. */
  generatedAt: Date;
};

const RECORD_TITLE = "Record of a signed authorisation";

function size(bytes: number) {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function statusLine(record: AuthorizationRecord): string {
  if (record.state === "open") return `Waiting for the check by ${SITE}. It does not count yet.`;
  const at = record.decidedAt ? moment(record.decidedAt) : "an unknown moment";
  if (record.state === "rejected") return `Not accepted on ${at}. It does not count.`;
  if (record.state === "closed") return `Closed without a decision on ${at}. It does not count.`;
  const until = record.validUntil ? ` Valid until ${day(record.validUntil)}.` : "";
  const ended = record.endedAt ? ` Ended early on ${moment(record.endedAt)}.` : "";
  return `Confirmed with the signer on ${at}.${until}${ended}`;
}

function recordDocument(record: AuthorizationRecord): PdfDocument {
  const version = statementVersionOf(record.version);
  const current = version === STATEMENT_VERSION;
  const checksum = statementChecksum(record, version);
  const typed = [record.signer.name, record.signer.title, record.signer.organisation, record.signer.email, record.signer.phone, record.document.fileName, record.accountEmail, record.reason ?? "", record.userAgent ?? ""];

  const blocks: PdfBlock[] = [
    { kind: "title", text: RECORD_TITLE, sub: `What ${SITE} holds on the signed authorisation for ${record.host}.` },
    {
      kind: "facts",
      rows: [
        ...subjectLines(record, version),
        ...(checksum ? [{ label: "Text checksum (SHA-256):", value: checksum, mono: true }] : []),
        { label: "Request:", value: record.requestId, mono: true },
        { label: "Status:", value: statusLine(record) },
        { label: "Record made:", value: moment(record.generatedAt) },
      ],
    },
    { kind: "heading", text: "The signer, as entered at the upload" },
    {
      kind: "facts",
      rows: [
        { label: "Name:", value: record.signer.name },
        { label: "Job title:", value: record.signer.title },
        { label: "Organisation:", value: record.signer.organisation },
        { label: "Business email:", value: record.signer.email },
        { label: "Phone:", value: record.signer.phone },
      ],
    },
    { kind: "heading", text: "The signed document, as received" },
    {
      kind: "facts",
      rows: [
        { label: "File:", value: `${record.document.fileName} (${record.document.contentType}, ${size(record.document.bytes)})` },
        { label: "SHA-256 of the file:", value: record.document.sha256, mono: true },
        { label: "Received:", value: moment(record.submittedAt) },
        { label: "Uploaded by:", value: `the account ${record.accountEmail}` },
        { label: "IP address:", value: record.ip || "not recorded" },
        { label: "Browser:", value: record.userAgent || "not recorded" },
      ],
    },
    { kind: "paragraph", text: "The file is stored as it was received. Its SHA-256 shows that it has not changed since: the same file always gives the same value.", muted: true },
    { kind: "heading", text: "The check" },
  ];

  if (record.state === "open") {
    blocks.push({ kind: "paragraph", text: `Staff of ${COMPANY.name} confirm the permission with the signer, through a channel they find themselves, before they decide.` });
  } else {
    blocks.push({
      kind: "facts",
      rows: [
        { label: "Outcome:", value: record.state === "approved" ? "Accepted" : record.state === "rejected" ? "Not accepted" : "Closed without a decision" },
        ...(record.decidedAt ? [{ label: "Decided:", value: moment(record.decidedAt) }] : []),
        ...(record.channel ? [{ label: "Contact with the signer:", value: record.channel }] : []),
        ...(record.state === "rejected" && record.reason ? [{ label: "Reason:", value: record.reason }] : []),
        ...(record.state === "approved" && record.validUntil ? [{ label: "Valid until:", value: day(record.validUntil) }] : []),
        ...(record.state === "approved" && record.endedAt ? [{ label: "Ended early:", value: moment(record.endedAt) }] : []),
      ],
    });
  }
  if (typed.some(pdfLossy)) {
    blocks.push({ kind: "paragraph", text: `Some letters in the details above cannot be shown in this document and were replaced. ${SITE} holds them as they were entered.`, muted: true });
  }

  blocks.push({ kind: "heading", text: "The statement that was signed" });
  if (current) {
    const text = statementText();
    blocks.push(
      { kind: "paragraph", text: `Version ${version} of the statement follows in full, for this target, this account and this reference. The signature is in the stored file, not in this record.` },
      { kind: "pageBreak" },
      { kind: "title", text: text.title, sub: text.summary },
      { kind: "facts", rows: subjectLines(record, version) },
      ...(text.preamble ?? []).map((paragraph): PdfBlock => ({ kind: "paragraph", text: paragraph })),
      ...articleBlocks(text),
    );
  } else if (version === "1" || version === "2") {
    blocks.push(
      { kind: "paragraph", text: `Version ${version} of the statement was these words. The signature is in the stored file, not in this record.` },
      { kind: "paragraph", text: legacyStatementBody(version) },
    );
  } else {
    blocks.push({ kind: "paragraph", text: `The request was signed under version ${version} of the statement, which is no longer the current one. The stored file holds its words and the signature.` });
  }

  return {
    title: `${RECORD_TITLE}: ${record.host}`,
    subject: `What ${SITE} holds on the signed authorisation for ${record.host}.`,
    author: AUTHOR,
    createdAt: record.generatedAt,
    language: "en",
    brand: BRAND,
    footer: {
      line: `${SITE} · ${RECORD_TITLE} · ${record.host} · request ${record.requestId}`,
      ...(checksum ? { mono: `Text checksum (SHA-256): ${checksum}` } : {}),
    },
    blocks,
  };
}

/** What we hold on one uploaded authorization, with the statement it was signed under, for the account that uploaded it. */
export function authorizationRecordPdf(record: AuthorizationRecord): Uint8Array {
  return renderPdf(recordDocument(record));
}
