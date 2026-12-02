// verify_claims.mjs - the mandatory second opinion for a scan report.
// Usage:
//   node verify_claims.mjs <scan-dir> [--copy] [--lang nl] [--force] [--json]
//
// Phase 1 (claims): pairs every source finding in findings.json with the raw tool
// results indexed in evidence.json and asks one question: is the claim reproduced by
// an actual observation, or is it only an agent's own report? A flag only counts as
// earned when the string appears in a real network response. Agent JSON dumps are
// detected and never count as proof. This phase is advisory input for report_ai.mjs.
//
// Phase 2 (--copy): additionally audits the generated content.<lang>.json files.
// Statuses may not exceed what the evidence supports, partial claims need a
// status_note and hedge wording, and affirmative retrieval/impact copy is blocked.
// A report is not done until this phase passes. Exit 1 when blocked (unless --force).
//
// Writes verification.json and verification.md next to findings.json. Deterministic,
// no network. Exit 2 for missing input or bad usage.
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const dir = args.find((a) => !a.startsWith("--"));
if (!dir) {
  console.error("usage: node verify_claims.mjs <scan-dir> [--copy] [--lang nl] [--force] [--json]");
  process.exit(2);
}
const COPY = args.includes("--copy");
const FORCE = args.includes("--force");
const JSON_OUT = args.includes("--json");
const langIndex = args.indexOf("--lang");
const LANG = langIndex >= 0 ? args[langIndex + 1] : null;

const readJson = (file, fallback) => {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; }
};
const text = (value) => {
  if (typeof value === "string") return value;
  try { return JSON.stringify(value); } catch { return String(value ?? ""); }
};
const readText = (file) => {
  try { return fs.readFileSync(file, "utf8"); } catch { return ""; }
};
const uniq = (list) => [...new Set(list.filter(Boolean))];
const mtimeMs = (file) => { try { return fs.statSync(file).mtimeMs; } catch { return 0; } };
const clip = (value, max) => {
  const s = String(value ?? "");
  return s.length > max ? `${s.slice(0, max)}...` : s;
};
const arr = (value) => (Array.isArray(value) ? value : []);

const scanFile = path.join(dir, "scan.json");
const findingsFile = path.join(dir, "findings.json");
const evidenceFile = path.join(dir, "evidence.json");
if (!fs.existsSync(findingsFile)) {
  console.error(`verify_claims: missing ${findingsFile}`);
  process.exit(2);
}
if (!fs.existsSync(evidenceFile)) {
  console.error(`verify_claims: missing ${evidenceFile}. Run: node evidence_build.mjs ${dir}`);
  process.exit(2);
}
const scan = readJson(scanFile, {});
const findingsData = readJson(findingsFile, { findings: [] });
const evidenceData = readJson(evidenceFile, { findings: [] });
const sourceFindings = arr(findingsData.findings);
const evidenceFindings = arr(evidenceData.findings);

// ---------- text and tool-call classifiers ----------
// A tool call is "network" when it actually talks to the target. Local file greps,
// report-file reads and agent JSON dumps are explicitly not proof.
const NON_NETWORK_TOOLS = new Set(["read", "write", "edit", "glob", "grep"]);
const REPORT_FILE_RE = /(?:m_final|f_final|ffinal|final_report|chain-final|ex-final|rd-final|authz-report|evidence\.json|findings\.json|attack-chain\.json|verification\.json|overseer\.json|chain-evidence|a-evidence|board\.mjs|board\.jsonl|dossier\.mjs|dossier\.jsonl)/i;
const HTTP_URL_RE = /\bhttps?:\/\/[^\s'"`)]+/i;
const FETCH_RE = /\b(fetch|curl|Invoke-WebRequest|Invoke-RestMethod|https?\.get|https?\.request|axios|got\()/i;

const isSelfReportResult = (result) =>
  /"confirmed"\s*:\s*(?:true|false)/.test(result)
  || /"src_n"\s*:/.test(result)
  || /"coverage"\s*:\s*\{[^}]*"routesProbed"/i.test(result);

const isNetworkItem = (item) => {
  const tool = String(item.tool || "").toLowerCase();
  const command = String(item.command || "");
  const result = String(item.result || "");
  if (NON_NETWORK_TOOLS.has(tool)) return false;
  if (/^\s*(?:Get-Content|Select-String|Write-Output|Get-ChildItem|type\s|cat\s)/i.test(command)) return false;
  if (REPORT_FILE_RE.test(command)) return false;
  if (!command.trim()) return false;
  if (isSelfReportResult(result)) return false;
  const hasUrl = HTTP_URL_RE.test(command);
  const hasFetch = FETCH_RE.test(command);
  // A dump of local JavaScript or HTML is not an observation of the target.
  const codeDump = !hasUrl && !hasFetch
    && /(?:function\s+\w+\s*\(|=>\s*\{|\bn\.jsx\(|document\.|module\.exports|readFileSync)/.test(result);
  if (codeDump) return false;
  const hasApiPath = /['"`]\s*\/[0-9][A-Za-z0-9._~!$&'()*+,;=:@%/-]{1,}/.test(command)
    || /\/1\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]{2,}/.test(command)
    || /\/api\//.test(command);
  const hasStatusInResult = statusesOf(result).length > 0;
  const apiInResult = /["']\/(?:api|1|2|v\d)\/[A-Za-z0-9._~!$&'()*+,;=:@%/:-]{2,}/.test(result);
  const payloadInResult = /"(?:data|id|ownerId|file|files|status|token|owner|receiptPdf|formattedReceiptString|error|message|address)"\s*:/.test(result);
  const scripty = /(?:^|[\s;&|])node\b|\.mjs\b|\.py\b|(?:^|[\s;&|])python\b|Invoke-|curl\b/i.test(command);
  if (hasUrl || hasFetch) return true;
  return scripty && (hasApiPath || apiInResult || hasStatusInResult || payloadInResult);
};

const STATUS_PATTERNS = [
  /HTTP\/[12](?:\.[01])?\s+(\d{3})/g,
  /->\s*(\d{3})\b/g,
  /"st"\s*:\s*(\d{3})/g,
  /"status"\s*:\s*(\d{3})/g,
  /\bstatus\s*[:=]\s*(\d{3})\b/gi,
  /\b(?:status\s*code|code|geocode|response|retry)\s*[:=]?\s*(\d{3})\b/gi,
  /(?:=>|\u2192)\s*(\d{3})\b/g,
  /\[(\d{3})\]\s/g,
  /\b(\d{3})\s+(?:\d{3,}\s*bytes|bytes)\b/g,
];
function statusesOf(value) {
  const s = String(value || "");
  const out = [];
  for (const re of STATUS_PATTERNS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(s)) !== null) out.push(Number(m[1]));
  }
  return out;
}

const HMW_RE = /HMW\{[^}\s]{1,160}\}/g;
function flagsOf(value) {
  const s = text(value);
  HMW_RE.lastIndex = 0;
  return uniq([...s.matchAll(HMW_RE)].map((m) => m[0]));
}

const COMMON_WORDS = new Set([
  "status", "data", "error", "message", "details", "code", "type", "request", "response",
  "method", "path", "body", "headers", "result", "value", "values", "name", "id", "json",
  "http", "https", "content", "application", "charset", "utf", "true", "false", "null",
  "title", "severity", "endpoint", "vector", "observed", "flag", "confirmed", "items",
  "receipt", "pdf", "user", "users", "account", "accounts", "token", "jwt", "admin",
]);

// Endpoint paths mentioned by a finding (same idea as evidence_build.mjs, stricter).
// Absolute URLs are reduced to their pathname first: otherwise scheme://host matches
// the relative-path regex and the only useful path is lost.
function endpointPathsOf(finding) {
  const raw = [finding.endpoint, finding.vector, finding.evidence, finding.proof].map(text).join(" ")
    .replace(/https?:\/\/[^\s/'"`]+/gi, "");
  return uniq((raw.match(/\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]{2,}/g) || [])
    .map((p) => p.replace(/[.,;:)\]}]+$/, ""))
    .filter((p) => !p.startsWith("//") && p.length >= 3)
    .filter((p) => !/^\/1\.[01]$/.test(p) && !/^\/(?:json|html|xml|plain|javascript|css)$/i.test(p))
    .slice(0, 6));
}

const STRONG_TOKEN_PATTERNS = [
  /\bNO_[A-Z_]{3,}\b/g,                        // business error codes
  /\b\d{1,3}\/\d{1,3}\b/g,                     // ratios like 14/14
];
const WEAK_TOKEN_PATTERNS = [
  /"([a-z][A-Za-z0-9_]{3,})"\s*:/g,           // quoted JSON keys in the claimed response
  /\b[a-z]+(?:[A-Z][A-Za-z0-9]+){1,3}\b/g,     // camelCase payload fields
  /\b[A-Z][a-z]+(?:[A-Z][a-z0-9]+){1,3}\b/g,   // PascalCase payload fields
];
function claimTokensOf(finding) {
  const responsePart = [finding.evidence?.response, finding.response].map(text).join(" \n ");
  const observedPart = [finding.evidence?.observed, finding.observed].map(text).join(" \n ");
  const raw = `${responsePart}\n${observedPart}`;
  const strong = [];
  for (const re of STRONG_TOKEN_PATTERNS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(raw)) !== null) strong.push(m[1] || m[0]);
  }
  // HTTP status codes and security headers the claim says it saw are strong tokens too:
  // if the report says "500" or "content-security-policy", the raw run must show it.
  const STATUS_CLAIM_RE = /\b(200|201|204|400|401|403|404|405|429|500|502|520)\b/g;
  let sm;
  while ((sm = STATUS_CLAIM_RE.exec(responsePart)) !== null) strong.push(sm[1]);
  const HEADER_CLAIM_RE = /\b(?:content-security-policy(?:-report-only)?|x-frame-options|strict-transport-security|access-control-allow-(?:origin|credentials)|www-authenticate|set-cookie|x-content-type-options)\b/gi;
  let hm;
  while ((hm = HEADER_CLAIM_RE.exec(raw)) !== null) strong.push(hm[0].toLowerCase());
  const weak = [];
  for (const re of WEAK_TOKEN_PATTERNS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(raw)) !== null) {
      const token = m[1] || m[0];
      if (!token || token.length < 4) continue;
      if (COMMON_WORDS.has(String(token).toLowerCase())) continue;
      if (/^(?:HTTP|GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/i.test(token)) continue;
      weak.push(token);
    }
  }
  return { strong: uniq(strong).slice(0, 12), weak: uniq(weak).slice(0, 14) };
}

const flagsOfFinding = (finding) => uniq([
  ...flagsOf(finding),
  ...flagsOf(finding.evidence),
  finding.flag,
]).filter((flag) => /^HMW\{[^}]+\}$/.test(String(flag)));

// A flag is target-issued or it is not. Look for it in every real network result of the
// scan, not only in the six items evidence_build paired with this finding: the call that
// returned the flag is not always the call that mentions the endpoint.
const globalNetworkTexts = [];
for (const evEntry of evidenceFindings) {
  for (const item of arr(evEntry.items)) {
    if (!isNetworkItem(item)) continue;
    const result = String(item.result || "");
    if (isSelfReportResult(result) || REPORT_FILE_RE.test(String(item.command || ""))) continue;
    globalNetworkTexts.push(result);
  }
}

// ---------- per-finding claim verification ----------
const severityRank = { critical: 4, high: 3, medium: 2, low: 1, info: 0 };
const IMPACT_RE = /(receipt|bon\b|bonnen|pdf|customer|klant|pii|personal data|persoonsgegevens|invoice|factuur|iban|bic|payment|betaal|credential|wachtwoord|password|session|cookie|jwt|token|admin|address|adres|telefoon|email)/i;
const IMPACT_VERB_RE = /(returns?|retriev|reveal|expos|download|gives|leaks?|disclos|provides?|enables?|allows?|read|retrieves?|inzien|opvragen|ophalen)/i;

const claimVerification = [];
for (let i = 0; i < sourceFindings.length; i += 1) {
  const finding = sourceFindings[i] || {};
  const ev = evidenceFindings.find((e) => Number(e.index) === i + 1)
    || evidenceFindings.find((e) => e.title && e.title === finding.title)
    || null;
  const items = arr(ev?.items);
  const allFlags = flagsOfFinding(finding);
  const paths = endpointPathsOf(finding);
  const claimStatus = String(finding.status || "").toUpperCase();
  const confirmedClaim = claimStatus === "CONFIRMED" || (claimStatus === "" && finding.confirmed === true);
  const suspectedClaim = claimStatus === "SUSPECTED" || finding.confirmed === false;

  const enriched = items.map((item) => ({
    item,
    self: isSelfReportResult(String(item.result || "")) || REPORT_FILE_RE.test(String(item.command || "")),
    net: isNetworkItem(item),
    statuses: statusesOf(String(item.result || "")),
  }));
  const network = enriched.filter((x) => x.net);
  const independent = network.filter((x) => !x.self);
  const pathRegexes = paths.map((p) => {
    const escaped = p
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      .replace(/:[A-Za-z_][A-Za-z0-9_]*/g, "[^/\\s\"'<>]+");
    // Segment-accurate: "/login" must not match "/1/auth/login". The delimiters around
    // a real path are quotes, spaces, brackets or the start/end of the text.
    return new RegExp(`(?:^|[\\s"'\`=(,;])${escaped}(?=[\\s"'\`),;<]|$|\\?)`);
  });
  const pathMatches = (x) => {
    if (!pathRegexes.length) return false;
    // Reduce absolute URLs to their pathname so https://host/1/x matches /1/x.
    const hay = `${x.item.command || ""}\n${x.item.result || ""}`.replace(/https?:\/\/[^\s/'"`]+/gi, "");
    return pathRegexes.some((re) => re.test(hay));
  };
  const flagHit = (x) => allFlags.some((flag) => String(x.item.result || "").includes(flag));
  const payloadLike = (x) => {
    const result = String(x.item.result || "");
    return /"(?:data|id|ownerId|file|files|status|token|owner|receiptPdf|formattedReceiptString|error|message|address)"\s*:/.test(result)
      || /["']\/(?:api|1|2|v\d)\//.test(result);
  };

  // Earning is scan-wide: the call that returned the flag is not always the call that
  // mentions the endpoint, and a flag is either target-issued or it is not.
  const earnedFlags = allFlags.filter((flag) => globalNetworkTexts.some((result) => result.includes(flag)));
  const unearnedFlags = allFlags.filter((flag) => !earnedFlags.includes(flag));
  const agents = uniq(independent.map((x) => String(x.item.agent || "agent")));
  const mechanismProven = independent.some((x) =>
    (pathMatches(x) && (x.statuses.length > 0 || payloadLike(x))) || flagHit(x))
    || (paths.length === 0 && independent.some((x) => flagHit(x) || (x.statuses.length > 0 && payloadLike(x))));

  const { strong, weak } = claimTokensOf(finding);
  const resultText = (x) => String(x.item.result || "");
  const reproducedStrong = strong.filter((token) => independent.some((x) => resultText(x).includes(token)));
  const missingStrong = strong.filter((token) => !reproducedStrong.includes(token));
  const reproducedWeak = weak.filter((token) => independent.some((x) => resultText(x).includes(token)));
  const missingWeak = weak.filter((token) => !reproducedWeak.includes(token));
  const missingTokens = uniq([...missingStrong, ...missingWeak]).slice(0, 12);

  const claimText = [finding.title, finding.endpoint, finding.vector, finding.evidence, finding.proof].map(text).join(" ");
  const claimsImpact = IMPACT_RE.test(claimText) && IMPACT_VERB_RE.test(claimText);
  const positiveResponse = independent.some((x) => {
    if (!pathMatches(x)) return false;
    if (x.statuses.some((s) => s >= 200 && s < 300)) return true;
    if (earnedFlags.length > 0) return true;
    return payloadLike(x) && /(location|address|provider|billing|receipt|pdf|file|owner|user|account|data)/i.test(resultText(x));
  });
  const impactProven = claimsImpact ? positiveResponse : true;

  const issues = [];
  if (unearnedFlags.length && confirmedClaim) {
    issues.push({
      code: "flag-not-earned",
      level: "warn",
      message: `${unearnedFlags.length} declared flag(s) were never returned by the target: ${unearnedFlags.join(", ")}`,
    });
  }
  if (missingTokens.length) {
    issues.push({
      code: "claim-not-reproduced",
      level: "warn",
      message: `claimed observation token(s) not found in any network response: ${missingTokens.join(", ")}`,
    });
  }
  if (claimsImpact && !impactProven) {
    issues.push({
      code: "impact-not-proven",
      level: "warn",
      message: "the claim describes data retrieval or exposure, but no successful response for the endpoint was observed; report as partial, not confirmed",
    });
  }
  if (!independent.length) {
    issues.push({ code: "no-network-evidence", level: "warn", message: "no real network tool result was indexed for this finding (self-report or local file reads only)" });
  }
  if (confirmedClaim && ["critical", "high"].includes(String(finding.severity || "").toLowerCase()) && agents.length < 2) {
    issues.push({
      code: "single-opinion",
      level: "warn",
      message: `confirmed ${finding.severity} claim reproduced by ${agents.length || 0} agent(s); the second opinion requires at least two independent observations`,
    });
  }

  let verdict;
  if (!mechanismProven) verdict = "unsupported";
  else if ((claimsImpact && !impactProven) || missingStrong.length > 0) verdict = "partial";
  else verdict = "supported";

  let recommendedStatus;
  if (suspectedClaim) recommendedStatus = "vermoedelijk";
  else if (verdict === "supported") recommendedStatus = "bevestigd";
  else if (verdict === "partial") recommendedStatus = "deels_bevestigd";
  else recommendedStatus = "vermoedelijk";

  if (confirmedClaim && recommendedStatus !== "bevestigd") {
    issues.push({
      code: "status-overclaimed",
      level: "warn",
      message: `source reports CONFIRMED but the evidence supports at most ${recommendedStatus}`,
    });
  }

  claimVerification.push({
    index: i + 1,
    id: finding.id || ev?.id || `F-${i + 1}`,
    title: finding.title || ev?.title || "",
    severity: String(finding.severity || ev?.severity || "").toLowerCase(),
    claimStatus: confirmedClaim ? "CONFIRMED" : suspectedClaim ? "SUSPECTED" : "UNDECLARED",
    verdict,
    recommendedStatus,
    evidenceItems: items.length,
    networkItems: independent.length,
    independentAgents: agents,
    earnedFlags,
    unearnedFlags,
    issues,
  });
}

// ---------- scan-wide flag audit ----------
const allDeclaredFlags = uniq(claimVerification.flatMap((f) => [...f.earnedFlags, ...f.unearnedFlags]));
const earnedFlags = uniq(claimVerification.flatMap((f) => f.earnedFlags));
const unearnedFlags = allDeclaredFlags.filter((flag) => !earnedFlags.includes(flag));

// ---------- copy audit (phase 2) ----------
const CONTENT_LANGS = ["nl", "en", "de", "fr", "es", "pt", "it", "zh"];
const statusRank = { vermoedelijk: 1, deels_bevestigd: 2, bevestigd: 3 };
const copyIssues = [];
const copyLanguages = [];
function hedgePresent(value) {
  return /\b(kan|kunnen|mogelijk|vermoedelijk|waarschijnlijk|niet aangetoond|niet bewezen|nog niet|onduidelijk|vermoed|zou|zouden|may|might|could|possible|possibly|suspected|not proven|not demonstrated|likely|unclear|appears|kann|könnte|möglich|vermutlich|nicht nachgewiesen|wahrscheinlich)\b/i.test(String(value || ""));
}
// A regex literal is truthy, so a chain like /a/i || /b/i silently drops every
// alternative after the first. Keep the patterns in an array and test them explicitly.
const AFFIRMATIVE_PATTERNS = [
  /(?:^|[\s.;:!?])(?:de\s+)?(?:zoekactie|zoekopdracht|endpoint|api|website|server|service)\s+(?:werkt|geeft|levert|toont|retourneert|returns?|gives?|provides?|exposes?|reveals?)\b[^.]{0,120}\b(?:bon|bonnen|receipt|pdf|gegevens|data|persoonsgegevens|klantgegevens|address|invoice|token|sessie|session)\b/i,
  /\b(?:je|u|iedereen|everyone|anyone|an attacker)\s+(?:kan|kunt|kunnen|can|could|may)\s+(?:\w+\s+){0,3}(?:inzien|opvragen|ophalen|downloaden|read|retrieve|download|access)\b[^.]{0,100}\b(?:bon|bonnen|receipt|pdf|gegevens|data|persoonsgegevens|klantgegevens|invoice|token|sessie|session|address)\b/i,
  /\b(?:een aanvaller|aanvallers|an attacker|attackers)\b[^.]{0,40}\b(?:leest|krijgt|ziet|kan|kunt|kunnen|reads|gets|sees|can)\b[^.]{0,90}\b(?:bon|bonnen|receipt|pdf|gegevens|data|persoonsgegevens|klantgegevens|invoice|token|sessie|session|address|adres)\b/i,
  /\b(?:bonnen|receipts?|gegevens|data)\b[^.]{0,40}\b(?:worden|wordt|are|is)\b[^.]{0,40}\b(?:gelezen|opgevraagd|gedownload|read|retrieved|downloaded)\b/i,
  /\b(?:levert|geeft|retourneert|returns?|delivers?|provides?)\s+(?:een\s+|a\s+)?(?:downloadbare\s+|downloadable\s+)?(?:bon|receipt)\b/i,
];
const isAffirmative = (value) => AFFIRMATIVE_PATTERNS.some((re) => re.test(String(value || "")));
const NEGATION_RE = /\b(?:geen|niet|nooit|zonder|nergens|not|never|no|cannot|can't|without)\b/i;
// "kan" / "could" alone is not a hedge: an unproven "je kan de bon inzien" is still a
// result claim. Only an explicit uncertainty marker excuses an affirmative sentence.
const STRONG_HEDGE_RE = /\b(?:mogelijk|vermoedelijk|waarschijnlijk|niet aangetoond|niet bewezen|nog niet|onduidelijk|vermoed|zou|zouden|may|might|possibly|perhaps|suspected|not proven|not demonstrated|likely|unclear|kann|könnte|möglich|vermutlich|nicht nachgewiesen|wahrscheinlich)\b/i;

const copyFindingStatus = new Map(); // index -> {status, src_n}
if (COPY) {
  const languages = LANG ? [LANG] : CONTENT_LANGS;
  let auditedAny = false;
  for (const lang of languages) {
    const file = path.join(dir, `content.${lang}.json`);
    if (!fs.existsSync(file)) {
      if (LANG) copyIssues.push({ code: "copy-missing", level: "block", lang, message: `content.${lang}.json is missing; run report_ai.mjs --lang ${lang} first` });
      continue;
    }
    auditedAny = true;
    copyLanguages.push(lang);
    const content = readJson(file, null);
    if (!content || !Array.isArray(content.findings)) {
      copyIssues.push({ code: "copy-invalid", level: "block", lang, message: `content.${lang}.json has no findings array` });
      continue;
    }
    const covered = new Set();
    content.findings.forEach((item, itemIndex) => {
      const src = arr(item.src_n).map(Number).filter((n) => n >= 1 && n <= claimVerification.length);
      const sources = src.map((n) => claimVerification[n - 1]).filter(Boolean);
      src.forEach((n) => covered.add(n));
      const recommendedRank = sources.length
        ? Math.min(...sources.map((s) => statusRank[s.recommendedStatus] || 1))
        : 1;
      const saidStatus = String(item.status || "").toLowerCase();
      const saidRank = statusRank[saidStatus] || 0;
      if (!saidRank) {
        copyIssues.push({
          code: "copy-unknown-status",
          level: "block",
          lang,
          item: itemIndex + 1,
          src_n: src,
          message: `item "${clip(item.title, 80)}" has an unknown status ("${saidStatus}"); use bevestigd, deels_bevestigd or vermoedelijk`,
        });
      }
      if (saidRank > recommendedRank) {
        copyIssues.push({
          code: "copy-status-overclaimed",
          level: "block",
          lang,
          item: itemIndex + 1,
          src_n: src,
          message: `item "${clip(item.title, 80)}" says ${saidStatus}; verification supports at most ${Object.keys(statusRank).find((k) => statusRank[k] === recommendedRank) || "vermoedelijk"}`,
        });
      }
      if (saidStatus !== "bevestigd" && !String(item.status_note || "").trim()) {
        copyIssues.push({
          code: "copy-missing-status-note",
          level: "block",
          lang,
          item: itemIndex + 1,
          src_n: src,
          message: `item "${clip(item.title, 80)}" is ${saidStatus || "unclear"} but has no status_note saying what is proven and what is not`,
        });
      }
      const ledeRisk = `${item.lede || ""} ${item.risk || ""}`;
      if (saidRank < 3 || recommendedRank < 3) {
        // Clause-local check: split on sentence and clause boundaries so a hedge in one
        // clause cannot excuse an unhedged result claim in another.
        const chunks = String(ledeRisk).split(/[.!?;]\s+/).filter((chunk) => chunk.trim());
        const offending = chunks.find((chunk) => isAffirmative(chunk) && !NEGATION_RE.test(chunk) && !STRONG_HEDGE_RE.test(chunk));
        if (offending) {
          copyIssues.push({
            code: "copy-overclaim",
            level: "block",
            lang,
            item: itemIndex + 1,
            src_n: src,
            message: `item "${clip(item.title, 80)}" claims a retrieval/impact result without a hedge in the same sentence: "${clip(offending, 140)}"`,
          });
        }
      }
      copyFindingStatus.set(itemIndex + 1, { status: saidStatus, src_n: src });
    });
    const uncovered = claimVerification.map((f) => f.index).filter((n) => !covered.has(n));
    if (uncovered.length) {
      copyIssues.push({
        code: "copy-coverage",
        level: "warn",
        lang,
        message: `source finding(s) not summarised in content.${lang}.json: ${uncovered.join(", ")}`,
      });
    }
    if (unearnedFlags.length) {
      copyIssues.push({
        code: "unearned-flags-present",
        level: "warn",
        lang,
        message: `${unearnedFlags.length} declared flag(s) were not returned by the target; the report builder must hide them`,
      });
    }
    // A flag in the generated copy is never a target-issued proof token. The builder
    // masks these, but the copy audit must say so and never let it count as proof.
    const flattenStrings = (value, out = []) => {
      if (typeof value === "string") out.push(value);
      else if (Array.isArray(value)) value.forEach((entry) => flattenStrings(entry, out));
      else if (value && typeof value === "object") Object.values(value).forEach((entry) => flattenStrings(entry, out));
      return out;
    };
    const contentFlags = uniq(flattenStrings(content).flatMap((value) => [...String(value).matchAll(/HMW\{[^}]+\}/g)].map((m) => m[0])));
    if (contentFlags.length) {
      copyIssues.push({
        code: "copy-flag-mention",
        level: "warn",
        lang,
        message: `content.${lang}.json mentions ${contentFlags.length} HMW flag(s) in report text; the builder must mask them (${contentFlags.slice(0, 4).join(", ")})`,
      });
    }
  }
  if (!auditedAny) {
    copyIssues.push({ code: "copy-missing", level: "block", message: "no content.<lang>.json found; run report_ai.mjs before the copy audit" });
  }
}

// ---------- evidence freshness ----------
const evidenceStale = mtimeMs(evidenceFile) < mtimeMs(findingsFile);
const evidenceMismatch = evidenceFindings.length !== sourceFindings.length;
if (evidenceStale) {
  copyIssues.push({ code: "stale-evidence", level: "block", message: "evidence.json is older than findings.json; rerun evidence_build.mjs first" });
}
if (evidenceMismatch) {
  copyIssues.push({ code: "evidence-mismatch", level: "warn", message: `evidence.json has ${evidenceFindings.length} entries for ${sourceFindings.length} findings` });
}
if (!COPY && evidenceStale) {
  claimVerification.forEach((f) => f.issues.push({ code: "stale-evidence", level: "warn", message: "evidence index is older than the findings file" }));
}

// ---------- summary and output ----------
const count = (list, value) => list.filter((f) => f.verdict === value).length;
const findingsForSummary = claimVerification;
const claimIssues = claimVerification.flatMap((f) => f.issues.map((issue) => ({ ...issue, index: f.index })));
const allIssues = COPY ? [...claimIssues, ...copyIssues] : claimIssues;
const blocking = allIssues.filter((issue) => issue.level === "block");
const warnings = allIssues.filter((issue) => issue.level === "warn");
const copyPublishable = COPY ? blocking.length === 0 : false;

const verification = {
  version: 1,
  scanId: scan.id || path.basename(path.resolve(dir)),
  target: scan.url || evidenceData.target || "",
  phase: COPY ? "copy" : "claims",
  builtAt: new Date().toISOString(),
  evidenceBuiltAt: evidenceData.builtAt || "",
  language: LANG || (COPY ? "all" : null),
  summary: {
    findings: claimVerification.length,
    supported: count(findingsForSummary, "supported"),
    partial: count(findingsForSummary, "partial"),
    unsupported: count(findingsForSummary, "unsupported"),
    flagsEarned: earnedFlags.length,
    flagsUnearned: unearnedFlags.length,
    blocking: blocking.length,
    warnings: warnings.length,
    publishable: COPY ? copyPublishable : false,
    advisoryOnly: !COPY,
  },
  claims: {
    verdicts: claimVerification,
    flags: { declared: allDeclaredFlags, earned: earnedFlags, unearned: unearnedFlags },
    issues: claimIssues,
  },
  copy: COPY ? { languages: copyLanguages, issues: copyIssues, publishable: copyPublishable } : null,
  findings: claimVerification,
  issues: allIssues,
  publishable: COPY ? copyPublishable : false,
};

fs.writeFileSync(path.join(dir, "verification.json"), JSON.stringify(verification, null, 2));

const lines = [];
lines.push(`# Verificatie tweede mening - ${verification.scanId}`);
lines.push("");
lines.push(`Doel: ${verification.target || "-"}`);
lines.push(`Fase: ${verification.phase}${COPY ? ` (talen: ${copyLanguages.join(", ") || "geen"})` : " (advies voor de schrijver)"}`);
lines.push(`Bewijsindex: ${verification.evidenceBuiltAt || "onbekend"}`);
lines.push("");
lines.push("## Samenvatting");
lines.push("");
lines.push(`- Bevindingen: ${verification.summary.findings}`);
lines.push(`- Volledig gestaafd: ${verification.summary.supported}`);
lines.push(`- Deels gestaafd: ${verification.summary.partial}`);
lines.push(`- Onvoldoende gestaafd: ${verification.summary.unsupported}`);
lines.push(`- Testflags door het doel teruggegeven: ${earnedFlags.length}; niet teruggegeven: ${unearnedFlags.length}`);
lines.push(`- Blokkades: ${blocking.length}; waarschuwingen: ${warnings.length}`);
lines.push(`- Publiceerbaar: ${verification.publishable ? "ja" : "nee"}${!COPY ? " (dit is de adviesfase; de copy-fase beslist)" : ""}`);
lines.push("");
lines.push("## Bevindingen");
lines.push("");
lines.push("| # | Bevinding | Ernst | Claim | Verdict | Adviesstatus | Onafhankelijke agents | Flags earned |");
lines.push("|---|-----------|-------|-------|---------|--------------|-----------------------|--------------|");
for (const f of claimVerification) {
  lines.push(`| ${f.index} | ${clip(f.title || f.id, 90).replace(/\|/g, "\\|")} | ${f.severity || "-"} | ${f.claimStatus} | ${f.verdict} | ${f.recommendedStatus} | ${f.independentAgents.length} | ${f.earnedFlags.length} |`);
}
if (blocking.length) {
  lines.push("");
  lines.push("## Blokkades");
  lines.push("");
  blocking.forEach((issue) => lines.push(`- [${issue.code}]${issue.lang ? ` (${issue.lang})` : ""} ${issue.message}`));
}
if (warnings.length) {
  lines.push("");
  lines.push("## Waarschuwingen");
  lines.push("");
  warnings.slice(0, 40).forEach((issue) => lines.push(`- [${issue.code}]${issue.index ? ` #${issue.index}` : ""}${issue.lang ? ` (${issue.lang})` : ""} ${issue.message}`));
  if (warnings.length > 40) lines.push(`- ... en ${warnings.length - 40} meer; zie verification.json`);
}
fs.writeFileSync(path.join(dir, "verification.md"), lines.join("\n") + "\n");

if (JSON_OUT) {
  console.log(JSON.stringify({
    scanId: verification.scanId,
    phase: verification.phase,
    summary: verification.summary,
    blocking: blocking.map((i) => i.code),
  }, null, 2));
} else {
  console.log(`verification.${COPY ? "copy" : "claims"}: ${verification.summary.findings} findings, ${verification.summary.supported} supported, ${verification.summary.partial} partial, ${verification.summary.unsupported} unsupported, ${earnedFlags.length} earned / ${unearnedFlags.length} unearned flags, ${blocking.length} blocking, ${warnings.length} warnings`);
  if (COPY && blocking.length) console.log("publishable: NO; fix the blocking issues or use --force for an internal rebuild");
  else if (COPY) console.log("publishable: YES");
}

const exitBlocked = COPY && blocking.length > 0 && !FORCE;
process.exit(exitBlocked ? 1 : 0);
