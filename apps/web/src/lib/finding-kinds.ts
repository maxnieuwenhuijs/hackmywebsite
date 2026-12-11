// What a finding is about, with the icon the portal shows for it.
//
// A finding from the scanner carries a title, a severity, a status and an endpoint, nothing more
// (docs/WORKER-API.md). So its kind is read from words in the title and, when the title gives
// nothing away, from the endpoint. The rules run in order and the first match wins: specific
// terms of the trade first ("XSS", "which accounts exist"), broad ones last ("reveals").
//
// The kinds, their labels and their icons were approved by the owner on 4 December 2026 from a
// review page with a proposal and three alternatives for each kind. The icons are Material
// Symbols, the icon font the site already loads, so every name below is a real glyph.
//
// Pure and without imports on purpose: the unit tests load it directly and client components
// may import it.

export type FindingKindId =
  | "sqli" | "xss" | "command" | "ssrf" | "xxe" | "ssti" | "deserialization" | "prompt"
  | "idor" | "privilege" | "authBypass" | "bypass" | "rateLimit" | "passwords" | "session"
  | "enumAccounts" | "resetFlaw" | "mfa" | "csrf" | "redirect" | "clickjacking" | "cors"
  | "traversal" | "exposedFiles" | "secrets" | "personalData" | "disclosure" | "enumFiles"
  | "hiddenPaths" | "debug" | "health" | "fingerprint" | "audit"
  | "headers" | "tls" | "outdated" | "config" | "api" | "cloud" | "subdomain" | "email" | "cache"
  | "upload" | "logic" | "integrity" | "race" | "dos"
  | "other";

export type FindingKind = {
  id: FindingKindId;
  /**
   * A few words in plain English for what the finding is about. The site shows it in the visitor's language, from
   * findingKinds.<id> in messages/*.json (en.json holds the same words: tests/unit/finding-kinds.test.mjs).
   */
  label: string;
  /** The Material Symbols name of its icon. */
  icon: string;
};

export const FINDING_KINDS: Record<FindingKindId, Omit<FindingKind, "id">> = {
  sqli: { label: "Database injection", icon: "database" },
  xss: { label: "Script injection", icon: "code" },
  command: { label: "Command execution", icon: "terminal" },
  ssrf: { label: "Server-side requests", icon: "lan" },
  xxe: { label: "XML injection", icon: "data_object" },
  ssti: { label: "Template injection", icon: "format_shapes" },
  deserialization: { label: "Unsafe deserialization", icon: "data_array" },
  prompt: { label: "AI prompt injection", icon: "smart_toy" },
  idor: { label: "Other people's data", icon: "lock_open" },
  privilege: { label: "Admin access", icon: "admin_panel_settings" },
  authBypass: { label: "No sign-in needed", icon: "person_off" },
  bypass: { label: "Restriction bypass", icon: "door_open" },
  rateLimit: { label: "No limit on attempts", icon: "all_inclusive" },
  passwords: { label: "Passwords", icon: "password" },
  session: { label: "Sessions", icon: "cookie" },
  enumAccounts: { label: "Reveals accounts", icon: "person_search" },
  resetFlaw: { label: "Password reset", icon: "lock_reset" },
  mfa: { label: "Two-factor sign-in", icon: "phonelink_lock" },
  csrf: { label: "Cross-site requests", icon: "swap_horiz" },
  redirect: { label: "Open redirect", icon: "alt_route" },
  clickjacking: { label: "Clickjacking", icon: "picture_in_picture" },
  cors: { label: "Cross-origin access", icon: "public" },
  traversal: { label: "File access", icon: "folder_open" },
  exposedFiles: { label: "Exposed files", icon: "folder_zip" },
  secrets: { label: "Secrets and keys", icon: "key" },
  personalData: { label: "Personal data", icon: "id_card" },
  disclosure: { label: "Information leak", icon: "visibility" },
  enumFiles: { label: "Reveals files", icon: "manage_search" },
  hiddenPaths: { label: "Hidden paths", icon: "travel_explore" },
  debug: { label: "Error details", icon: "bug_report" },
  health: { label: "Status page", icon: "monitor_heart" },
  fingerprint: { label: "Server details", icon: "fingerprint" },
  audit: { label: "No audit trail", icon: "history" },
  headers: { label: "Security headers", icon: "shield" },
  tls: { label: "Encryption in transit", icon: "encrypted" },
  outdated: { label: "Outdated software", icon: "update" },
  config: { label: "Misconfiguration", icon: "tune" },
  api: { label: "API exposure", icon: "api" },
  cloud: { label: "Cloud storage", icon: "cloud" },
  subdomain: { label: "Domains and DNS", icon: "language" },
  email: { label: "Email", icon: "mail" },
  cache: { label: "Caching", icon: "cached" },
  upload: { label: "File upload", icon: "upload_file" },
  logic: { label: "Payments and logic", icon: "shopping_cart" },
  integrity: { label: "Data integrity", icon: "post_add" },
  race: { label: "Race condition", icon: "sprint" },
  dos: { label: "Availability", icon: "bolt" },
  other: { label: "Security finding", icon: "policy" },
};

// In order: the first rule whose pattern matches the lowercased text wins.
const RULES: ReadonlyArray<readonly [FindingKindId, RegExp]> = [
  ["sqli", /(?<!\.)\bsql\b(?! (dump|file|backup|export))|\bsqli\b|nosql|database (query|injection)|union select/],
  ["xss", /\bxss\b|cross[- ]site script|script injection|html injection|inject(s|ed)? (a )?script|runs? (a |any |their |your )?scripts?\b|javascript (runs|injection)/],
  ["command", /command (injection|execution)|remote code|\brce\b|os command|shell command|runs? (system |shell )?commands/],
  ["ssrf", /\bssrf\b|server[- ]side request|internal (network|address|addresses|service|services|host|hosts)|metadata (service|endpoint)|169\.254\./],
  ["xxe", /\bxxe\b|external entit|(?<![.\w])xml\b(?!\.)/],
  ["ssti", /\bssti\b|template (injection|code)|evaluates? template/],
  ["deserialization", /deserializ|serialized object|unserialize|\bpickle\b/],
  ["prompt", /prompt injection|system prompt|chatbot|support bot|\bllm\b|\bai (assistant|chat|bot|feature)s?\b/],
  ["csrf", /\bcsrf\b|\bxsrf\b|cross[- ]site request|request forgery|forged request/],
  ["redirect", /open redirect|unvalidated redirect|redirect parameter|redirects? (visitors |users |you )?(to )?(any|another|an? (arbitrary|external|other))/],
  ["clickjacking", /clickjack|can be framed|framed by|in a frame|\biframe\b|frame-ancestors|x-frame-options/],
  ["cors", /\bcors\b|cross[- ]origin|access-control-allow-origin|any (other )?(website|site|origin) can (read|call|use)/],
  ["session", /session|cookie|\bjwt\b|bearer token/],
  ["enumAccounts", /which (accounts|users|emails|e-mails|usernames|user names|addresses) exist|(account|user|username|email) enumeration|enumerat\w* (accounts|users|emails)|reveals? (whether|if) an? (account|user|email)/],
  ["enumFiles", /which (files|folders|directories|paths|pages|resources) exist|(file|path|directory) enumeration/],
  ["resetFlaw", /password reset|reset (link|token|code|email|mail|page)|reset password/],
  ["mfa", /two[- ]factor|\b2fa\b|\bmfa\b|multi[- ]factor|second (sign-in|login|factor) step|one-time code|\botp\b/],
  ["rateLimit", /unlimited|no (rate )?limit|without (a )?(rate )?limit|rate[- ]limit|brute[- ]?force|guess(ing)?\b|throttl|lockout|lock out/],
  ["audit", /no trace|\baudit\b|not logged|no logging|monitoring|cannot be removed|can't be removed/],
  ["integrity", /add records|nobody can (remove|delete)|mass assignment|cannot (remove|delete) (them|records)/],
  ["race", /race condition|at the same time|simultaneous|concurrent|used twice|double (spend|use)/],
  ["passwords", /password|credential|sign-in details|login details|passwd/],
  ["exposedFiles", /\.git\b|\.env\b|\.bak\b|backup|database dump|\bdump\b|directory listing|folder listing|source map|\.sql\b/],
  ["secrets", /secret|api[- ]key|private key|key file|access key|token|\.pem\b|signing key/],
  ["personalData", /personal data|\bgdpr\b|\bavg\b|\bpii\b|phone numbers|date of birth|customer (data|records|details|addresses)/],
  ["logic", /price|payment|discount|coupon|voucher|checkout|basket|\bcart\b|negative (quantity|amount)|refund|business logic|order total/],
  ["cloud", /\bs3\b|bucket|blob storage|cloud storage|storage account/],
  ["config", /misconfig|default (account|admin|config|setting|install)|test account|directory browsing/],
  ["subdomain", /subdomain|\bdns\b|dangling|\bcname\b|points to a deleted/],
  ["privilege", /\badmin\b|administrator|privilege|escalat|full control|superuser|root access/],
  ["upload", /upload/],
  ["traversal", /any file|read (local |server |arbitrary )?files?\b|file on the server|files? outside|path traversal|directory traversal|\.\.\/|source code|local file/],
  ["bypass", /bypass|different spelling|circumvent|(restricted|protected|private|blocked) \w+ (opens|loads|is reachable)|opens with|case[- ]insensitive|double[- ]encoded/],
  ["idor", /\bidor\b|insecure direct object|account takeover|take over (any|an|another|other) accounts?|\b(any|another|other|every) (account|user|customer|member)s?\b.{0,40}\b(read|see|open|view|access|change|edit|delete|download)|someone else|other (people|users|customers)|not (their|his|her) own|ownership|belongs? to (another|other)/],
  ["authBypass", /without (signing in|sign-in|a sign-in|login|logging in|an account|authentication|a password)|unauthenticated|no (login|sign-in|authentication) (needed|required)|anonymous (visitor|user)s? can|publicly (reachable|accessible)/],
  ["hiddenPaths", /robots\.txt|sitemap|hidden (folder|path|page|director|endpoint)/],
  ["health", /health|status page|\/status\b|actuator|metrics (page|endpoint)/],
  ["outdated", /outdated|out of date|end of life|end-of-life|(unsupported|old|older|vulnerable) version|unpatched|known vulnerab|cve-\d/],
  ["fingerprint", /banner|version|powered[- ]by|server header|fingerprint/],
  ["debug", /stack trace|debug|error (message|page|detail)s?|verbose|technical details|exception|traceback/],
  ["headers", /header|content-security-policy|\bcsp\b|\bhsts\b|strict-transport|x-content-type|referrer-policy|permissions-policy/],
  ["tls", /\btls\b|\bssl\b|certificate|plain http|unencrypted|over http\b|\bhttps\b|mixed content|cipher/],
  ["email", /\bspf\b|\bdkim\b|\bdmarc\b|spoof|e-?mail (security|spoofing|relay)|mail server|\bsmtp\b/],
  ["cache", /cache/],
  ["api", /graphql|introspection|swagger|openapi|api (docs|documentation|schema|explorer)/],
  ["dos", /denial of service|\bdos\b|resource exhaustion|crash(es)?\b|keeps the server busy|slows? down the (site|server)/],
  ["disclosure", /reveal|named to|expos|disclos|leak|visible to|shown to|published|shares?\b|readable by/],
];

function match(text: string): FindingKindId | null {
  const lower = text.toLowerCase();
  for (const [id, pattern] of RULES) if (pattern.test(lower)) return id;
  return null;
}

/** The kind of a finding: from its title, else from its endpoint, else "other" with the neutral icon. */
export function findingKind(finding: { title?: string | null; endpoint?: string | null }): FindingKind {
  const id = match(finding.title ?? "") ?? match(finding.endpoint ?? "") ?? "other";
  return { id, ...FINDING_KINDS[id] };
}
