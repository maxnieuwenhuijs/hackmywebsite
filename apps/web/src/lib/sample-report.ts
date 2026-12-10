// Public sample report, condensed and translated from a real run against PixelDrop:
// a deliberately vulnerable lab app with synthetic data (labs/pixeldrop, 127.0.0.1:4102).
// Source: scans/scan-mwakklp6-e06908 (content.nl.json, evidence.json, scan.json).
// Flags, passwords, tokens and working payloads are left out on purpose.

export type Severity = "critical" | "high" | "medium" | "low" | "info";

export type SampleFinding = {
  id: string;
  title: string;
  severity: Severity;
  status: "confirmed" | "suspected";
  where: string;
  seen: string;
  risk?: string;
  fix: string;
};

export const SAMPLE_META = {
  target: "PixelDrop",
  targetNote: "A file-sharing app we built around well-known, recent vulnerabilities. Synthetic data only.",
  date: "10 November 2026",
  agents: 10,
  steps: 286,
  rawFindings: 40,
};

export const SAMPLE_VERDICT = {
  severity: "critical" as Severity,
  title: "Seriously exposed. Not safe to run as is.",
  lede: "The site lets strangers do far too much. A visitor who never signs in can read files and staff passwords, and from there take over the admin account.",
  nextTitle: "Start here: close the download link",
  nextText:
    "This is the most dangerous flaw, because one request from a stranger returns the full source code. Fix it today, then test again with double-encoded paths.",
};

export const SAMPLE_FINDINGS: SampleFinding[] = [
  {
    id: "F-01",
    title: "Any account can read every private drop",
    severity: "critical",
    status: "confirmed",
    where: "GET /api/files/{id}",
    seen: "Sign in with an ordinary account, change the number in the link and you open someone else's file. The app never checks who owns it.",
    risk: "A stranger with a free account reads every private drop, the admin's included. If those files hold personal data, that is a reportable breach under GDPR.",
    fix: "Check ownership on every file request and return 403 or 404 otherwise. Test again with two accounts that try to open each other's files.",
  },
  {
    id: "F-02",
    title: "An anonymous visitor can read any file on the server",
    severity: "critical",
    status: "confirmed",
    where: "GET /download?file=",
    seen: "The download link accepts paths that escape the drop folder. Without signing in, one request returns the secret key file and the application source.",
    risk: "The source code contains staff passwords, so this single flaw opens the admin account.",
    fix: "Decode the path once, resolve it properly and only serve files inside the drop folder. Test again with double-encoded paths and with a normal file.",
  },
  {
    id: "F-03",
    title: "From anonymous visitor to full admin in three steps",
    severity: "critical",
    status: "confirmed",
    where: "/login and /admin",
    seen: "First a stranger reads the source code. It contains plaintext passwords. With those, they sign in as admin and see everything.",
    risk: "The attacker acts as the admin, reads every drop and the audit log.",
    fix: "Rotate every password and move them out of the code. Then confirm the old passwords are refused.",
  },
  {
    id: "F-04",
    title: "The restricted folder opens with a different spelling",
    severity: "high",
    status: "confirmed",
    where: "/download, internal folder",
    seen: "The app compares the folder name as plain text, so a slightly different spelling of the same path gets through. No sign-in needed.",
    risk: "Files meant only for the safety team are public, while the admin is the one who gets refused.",
    fix: "Normalise the path before the access check and fail closed when in doubt. Test again with several spellings, signed in and signed out.",
  },
  {
    id: "F-05",
    title: "Staff passwords are stored in the source code",
    severity: "high",
    status: "confirmed",
    where: "Application source file",
    seen: "Three passwords sit in plaintext in a source file that the download flaw can fetch.",
    risk: "Anyone who reads the file signs in as editor or admin.",
    fix: "Move secrets into server configuration and never serve source files. Confirm the old values no longer work.",
  },
  {
    id: "F-06",
    title: "An intruder leaves no trace and cannot be removed",
    severity: "high",
    status: "confirmed",
    where: "Audit log and sessions",
    seen: "The audit log is a fixed list, so a sign-in adds nothing to it. Sessions cannot be revoked centrally.",
    risk: "You would not notice a break-in, and you could not lock the intruder out, not even by changing the password.",
    fix: "Write every sign-in and file read to a real log, and add a way to end all sessions of an account at once.",
  },
  {
    id: "F-07",
    title: "Working sign-in details are published",
    severity: "medium",
    status: "confirmed",
    where: "A public drop and /api/files",
    seen: "A public drop contains real sign-in details, and the public API repeats them.",
    fix: "Remove the drop and rotate the password. Confirm the old password is refused.",
  },
  {
    id: "F-08",
    title: "The restricted drop is named to strangers",
    severity: "medium",
    status: "confirmed",
    where: "/api/files",
    seen: "Anonymous visitors see the restricted drop's name and size, and the access check only compares that name.",
    fix: "Leave restricted drops out of public responses, and confirm the name no longer appears in the API.",
  },
  {
    id: "F-09",
    title: "Forms have no protection against cross-site requests",
    severity: "medium",
    status: "suspected",
    where: "/upload and /logout",
    seen: "The upload form has no token of its own, and logging out works through a plain link that another site could trigger.",
    fix: "Add a token to every form and make logout a POST. Test again with a copied form on another site.",
  },
  {
    id: "F-10",
    title: "The session token appears in the sign-in response",
    severity: "medium",
    status: "confirmed",
    where: "POST /login",
    seen: "After signing in, the app returns the session token in the response body, which undoes the protection of the HttpOnly cookie.",
    fix: "Only set the token in the HttpOnly cookie and confirm the response no longer contains it.",
  },
  {
    id: "F-11",
    title: "Password guessing is unlimited",
    severity: "medium",
    status: "confirmed",
    where: "/login",
    seen: "The app never slows down or stops after failed attempts, so passwords can be guessed endlessly.",
    fix: "Limit attempts per account and per address. Test again with ten wrong passwords in a row.",
  },
  {
    id: "F-12",
    title: "Any account can add records, nobody can remove them",
    severity: "medium",
    status: "confirmed",
    where: "/upload and admin",
    seen: "Every account can add rows and there is no way to edit or delete them, so bad input stays forever.",
    fix: "Restrict who can add, and build edit and delete with proper permissions.",
  },
  {
    id: "F-13",
    title: "robots.txt reveals the hidden folders",
    severity: "low",
    status: "confirmed",
    where: "/robots.txt",
    seen: "robots.txt names the internal and secret folders and the download endpoint.",
    fix: "Remove internal folders from robots.txt.",
  },
  {
    id: "F-14",
    title: "Error messages reveal which files exist",
    severity: "low",
    status: "confirmed",
    where: "/download",
    seen: "The error after a failed download differs per case, which tells a stranger whether a file or folder exists.",
    fix: "Return one fixed error message. Test again with an existing and a missing file.",
  },
  {
    id: "F-15",
    title: "The health page shares technical details",
    severity: "info",
    status: "confirmed",
    where: "/healthz",
    seen: "The health page tells anyone which service and version are running.",
    fix: "Limit the health page to internal monitoring.",
  },
];

/** One real exchange from the evidence for F-01, trimmed. The demo account has the viewer role. */
export const SAMPLE_PROOF = {
  findingId: "F-01",
  request: `GET /api/files/1001
Cookie: pd_session=<demo viewer account>`,
  response: `200 OK
{
  "id": 1001,
  "name": "handover-notes.txt",
  "owner": { "name": "Mira (design)", "role": "editor" },
  "visibility": "private"
}`,
};

export const SAMPLE_PLAN: Array<{ when: string; items: Array<{ title: string; effort?: string }> }> = [
  {
    when: "Today",
    items: [
      { title: "Close the download link", effort: "medium" },
      { title: "Check the owner on every file", effort: "small" },
      { title: "Rotate all passwords", effort: "medium" },
      { title: "Really close the restricted folder", effort: "medium" },
      { title: "Build real logging and an emergency stop", effort: "large" },
    ],
  },
  {
    when: "This week",
    items: [
      { title: "Remove the published sign-in details" },
      { title: "Hide the restricted drop's name" },
      { title: "Protect forms against cross-site requests" },
      { title: "Take the token out of the sign-in response" },
      { title: "Limit sign-in attempts" },
      { title: "Restrict adding records and allow clean-up" },
    ],
  },
  {
    when: "This month",
    items: [
      { title: "Clean up robots.txt" },
      { title: "Use one fixed error message" },
      { title: "Limit the health page to internal monitoring" },
    ],
  },
];

export const SAMPLE_HELD_UP: Array<{ title: string; proof: string }> = [
  { title: "File names are validated on upload", proof: "Names with dots or slashes return 400" },
  { title: "No script injection through the download link", proof: "Script tags come back encoded" },
  { title: "The session is renewed at sign-in", proof: "The pre-login token returns 401" },
  { title: "Logging out really ends the session", proof: "Replaying the old token returns 401" },
  { title: "Editing and deleting through the API is closed", proof: "PUT, PATCH and DELETE return 404" },
  { title: "No SQL injection in the sign-in form", proof: "Every injection attempt gets the same 401" },
  { title: "Role headers are not trusted", proof: "A forged admin role header returns 403" },
  { title: "Simple path tricks are blocked", proof: "Single-encoded traversal returns 400" },
];

export const SAMPLE_LIMITS: Array<{ title: string; text: string }> = [
  { title: "Test environment", text: "The run used a lab app with synthetic data. No real customer data was involved." },
  {
    title: "No secrets in this report",
    text: "Passwords and tokens are left out, because printing them would spread them again.",
  },
  { title: "Test uploads remain", text: "A few test files are still pending in the lab environment." },
];

export const SEVERITY_ORDER: Severity[] = ["critical", "high", "medium", "low", "info"];

// Calm house style: neutral chips, colour only in a small dot and the summary bar.
export const SEVERITY_STYLE: Record<Severity, { label: string; dot: string }> = {
  critical: { label: "Critical", dot: "bg-red-500" },
  high: { label: "High", dot: "bg-orange-400" },
  medium: { label: "Medium", dot: "bg-amber-300" },
  low: { label: "Low", dot: "bg-sky-300" },
  info: { label: "Info", dot: "bg-slate-300" },
};

export const SEVERITY_CHIP =
  "inline-flex items-center gap-1.5 rounded-[2px] border border-slate-200 bg-white px-2 py-0.5 text-xs font-medium text-slate-700";

export function severityCounts(findings: SampleFinding[] = SAMPLE_FINDINGS) {
  return SEVERITY_ORDER.map((severity) => ({
    severity,
    count: findings.filter((finding) => finding.severity === severity).length,
  }));
}
