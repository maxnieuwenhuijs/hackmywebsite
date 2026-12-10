// The guides of the public site: tutorials, explainers and use cases, one page each at /guides/<slug>.
//
// This file holds everything about a guide that is not text: its address, its kind, its icon, its
// dates, its code samples and the guides it points to. The words are in messages/en.json under
// guides.items.<key>, so they are translated like the rest of the site. The page reads the number of
// paragraphs, sections, steps and questions from the English text, so adding a paragraph there is
// enough: nothing has to be counted here.
//
// Pure and without imports on purpose: the unit tests load it directly (tests/unit/guides.test.mjs).
//
// Every sentence of a guide must be true of what the product does, like the rest of the public
// site (tests/api/site-copy.test.mjs). Prices, periods and run times are placeholders that the page
// fills in from the code ({quick}, {proofDays} and the like, see guideValues in src/lib/guide-content.ts),
// so a guide cannot drift from the packages the portal sells.

export type GuideKind = "tutorial" | "explainer" | "useCase";

/** The order of the groups on /guides and on the homepage. */
export const GUIDE_KINDS: GuideKind[] = ["tutorial", "explainer", "useCase"];

export type CodeSample = {
  /** A short technical label above the block: "DNS", "HTML", "Terminal". Never translated. */
  label: string;
  code: string;
};

export type Guide = {
  /** The key under guides.items in the message files. */
  key: string;
  /** The address: /guides/<slug>. Lower case words with hyphens; never change one that is live. */
  slug: string;
  kind: GuideKind;
  /** Material Symbols name, as everywhere on the site. */
  icon: string;
  /** ISO dates, shown on the page and given to search engines. Raise `updated` when the text changes. */
  published: string;
  updated: string;
  /** The section whose numbered steps are the how-to of this guide, for the structured data. */
  howToSection?: number;
  /** Code samples by section number, shown under that section's text. Technical text: not translated. */
  code?: Record<number, CodeSample[]>;
  /** Keys of the guides shown under "Related guides". */
  related: string[];
};

// The example host is example.com (RFC 2606) and the example value has the shape of a real one
// (VALUE_PREFIX in src/lib/verification-core.ts) without being one.
const EXAMPLE_VALUE = "hmw-verify=0123456789abcdef0123456789abcdef01234567";

export const GUIDES: Guide[] = [
  {
    key: "firstTest",
    slug: "first-website-security-test",
    kind: "tutorial",
    icon: "rocket_launch",
    published: "2026-12-10",
    updated: "2026-12-10",
    howToSection: 1,
    related: ["verifyDomain", "prepareSite", "choosePackage"],
  },
  {
    key: "verifyDomain",
    slug: "verify-domain-ownership",
    kind: "tutorial",
    icon: "verified_user",
    published: "2026-12-10",
    updated: "2026-12-10",
    code: {
      1: [
        {
          label: "DNS",
          code: `Type    TXT\nName    _hackmywebsite.example.com\nValue   ${EXAMPLE_VALUE}`,
        },
        {
          label: "Terminal",
          code: "dig +short TXT _hackmywebsite.example.com\nnslookup -type=TXT _hackmywebsite.example.com",
        },
      ],
      2: [
        {
          label: "File",
          code: `https://example.com/.well-known/hackmywebsite-verification.txt\n\n${EXAMPLE_VALUE}`,
        },
        {
          label: "Terminal",
          code: "curl -i https://example.com/.well-known/hackmywebsite-verification.txt",
        },
      ],
      3: [
        {
          label: "HTML",
          code: `<head>\n  <meta name="hackmywebsite-verification" content="${EXAMPLE_VALUE}">\n</head>`,
        },
      ],
    },
    related: ["firstTest", "agencyClients", "prepareSite"],
  },
  {
    key: "prepareSite",
    slug: "prepare-website-for-penetration-test",
    kind: "tutorial",
    icon: "checklist",
    published: "2026-12-10",
    updated: "2026-12-10",
    howToSection: 1,
    related: ["firstTest", "choosePackage", "readReport"],
  },
  {
    key: "readReport",
    slug: "read-penetration-test-report",
    kind: "tutorial",
    icon: "description",
    published: "2026-12-10",
    updated: "2026-12-10",
    howToSection: 0,
    code: {
      3: [
        {
          label: "Request",
          code: "GET /api/invoices/1042 HTTP/1.1\nHost: shop.example.com\nCookie: session=<customer A>",
        },
        {
          label: "Response",
          code: 'HTTP/1.1 200 OK\nContent-Type: application/json\n\n{ "id": 1042, "customer": "customer B", "total": "129.00" }',
        },
      ],
    },
    related: ["firstTest", "whyTest", "aiPentest"],
  },
  {
    key: "whyTest",
    slug: "why-test-your-website-security",
    kind: "explainer",
    icon: "shield",
    published: "2026-12-10",
    updated: "2026-12-10",
    related: ["choosePackage", "aiPentest", "firstTest"],
  },
  {
    key: "choosePackage",
    slug: "quick-scan-vs-pentest-vs-deep",
    kind: "explainer",
    icon: "balance",
    published: "2026-12-10",
    updated: "2026-12-10",
    related: ["whyTest", "firstTest", "aiPentest"],
  },
  {
    key: "aiPentest",
    slug: "ai-penetration-testing-explained",
    kind: "explainer",
    icon: "hub",
    published: "2026-12-10",
    updated: "2026-12-10",
    related: ["choosePackage", "readReport", "whyTest"],
  },
  {
    key: "onlineShop",
    slug: "online-shop-security-test",
    kind: "useCase",
    icon: "storefront",
    published: "2026-12-10",
    updated: "2026-12-10",
    related: ["choosePackage", "prepareSite", "whyTest"],
  },
  {
    key: "saas",
    slug: "saas-penetration-test",
    kind: "useCase",
    icon: "cloud",
    published: "2026-12-10",
    updated: "2026-12-10",
    code: {
      1: [
        {
          label: "Access control",
          code: "GET /api/invoices/1041   signed in as customer A   200: own invoice\nGET /api/invoices/1042   signed in as customer A   must be 403 or 404, never 200",
        },
      ],
    },
    related: ["aiPentest", "choosePackage", "readReport"],
  },
  {
    key: "agencyClients",
    slug: "agency-client-website-security-test",
    kind: "useCase",
    icon: "handshake",
    published: "2026-12-10",
    updated: "2026-12-10",
    related: ["verifyDomain", "readReport", "choosePackage"],
  },
  {
    key: "beforeLaunch",
    slug: "security-test-before-launch",
    kind: "useCase",
    icon: "flag",
    published: "2026-12-10",
    updated: "2026-12-10",
    related: ["prepareSite", "choosePackage", "firstTest"],
  },
];

/**
 * The placeholders a guide may use, each filled in from the code that enforces it (guideValues in
 * src/lib/guide-content.ts): the package prices, the clean-result amounts, the usual run times and
 * the periods a balance, a proof and a code stay valid.
 */
export const GUIDE_VALUE_NAMES = [
  "quick",
  "pentest",
  "deep",
  "eliteQuick",
  "elitePentest",
  "eliteDeep",
  "cleanFee",
  "eliteCleanFee",
  "cleanReview",
  "quickTime",
  "pentestTime",
  "deepTime",
  "creditDays",
  "proofDays",
  "codeHours",
  "codeMinutes",
] as const;
export type GuideValueName = (typeof GUIDE_VALUE_NAMES)[number];

/** The pages of the public site a guide may link to, besides other guides. */
export const GUIDE_LINK_TARGETS = ["/", "/start", "/sample-report", "/abuse", "/guides"];

export const GUIDES_PATH = "/guides";

export function guidePath(guide: Pick<Guide, "slug">): string {
  return `${GUIDES_PATH}/${guide.slug}`;
}

export function guideBySlug(slug: string | null | undefined): Guide | null {
  return GUIDES.find((guide) => guide.slug === slug) ?? null;
}

export function guideByKey(key: string | null | undefined): Guide | null {
  return GUIDES.find((guide) => guide.key === key) ?? null;
}

export function guidesOfKind(kind: GuideKind): Guide[] {
  return GUIDES.filter((guide) => guide.kind === kind);
}

// ------------------------------------------------------------------ inline markup
//
// Guide text may carry two marks, so a paragraph can point to another page and show an exact value:
//   `code`            a value to copy or recognise, shown in a fixed-width face
//   [words](/path)    a link to a page of this site
// Nothing else is read as markup. A link that does not lead to a path of this site stays plain text,
// so a message file can never put a foreign address on the page.

export type InlinePart = { type: "text"; text: string } | { type: "code"; text: string } | { type: "link"; text: string; href: string };

const INLINE = /`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)/g;
const OWN_PATH = /^\/(?!\/)[a-z0-9\-/#]*$/;

export function parseInline(text: string): InlinePart[] {
  const parts: InlinePart[] = [];
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    const at = match.index ?? 0;
    if (at > last) parts.push({ type: "text", text: text.slice(last, at) });
    if (match[1] !== undefined) parts.push({ type: "code", text: match[1] });
    else if (OWN_PATH.test(match[3])) parts.push({ type: "link", text: match[2], href: match[3] });
    else parts.push({ type: "text", text: match[2] });
    last = at + match[0].length;
  }
  if (last < text.length) parts.push({ type: "text", text: text.slice(last) });
  return parts;
}

/** The text without its marks: for a description, a page title or structured data. */
export function plainText(text: string): string {
  return parseInline(text)
    .map((part) => part.text)
    .join("");
}

/** Every link in a text, for the test that checks they lead somewhere. */
export function linksIn(text: string): string[] {
  return parseInline(text).flatMap((part) => (part.type === "link" ? [part.href] : []));
}

/** "Prove it is yours" -> "prove-it-is-yours": the anchor of a section heading. */
export function anchorOf(title: string, index: number): string {
  const slug = plainText(title)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return slug ? slug : `section-${index + 1}`;
}
