// probe.mjs â€” HTTP client for hackmywebsite.ai agents.
// The host's curl.exe (schannel) and Invoke-WebRequest both fail on HTTPS here;
// node's fetch works. Every scan step should probe through this instead.
//
//   node probe.mjs GET https://example.com/
//   node probe.mjs GET https://example.com/api/users --header "authorization: Bearer x"
//   node probe.mjs POST https://example.com/api/login --body '{"u":"a"}'
//   node probe.mjs GET https://example.com/ --head
//   node probe.mjs GET https://example.com/ --max 200    (body chars to print)
//
// Prints JSON: {status, finalUrl, redirects, ms, headers, body}
//
// Request log for real runs: when the worker sets HMW_REQUEST_LOG to the run's
// requests.jsonl, every probe appends one JSONL row in the shape of
// worker/request-log.mjs — { ts, method, scheme, host, path, status, bytes, ms, ua,
// runId } — with the query string cut off the path. It never logs a body, a header, a
// cookie or an authorization value, a failed append stays silent, and without
// HMW_REQUEST_LOG this file behaves exactly as it always did and writes nothing.
// The run id comes from HMW_RUN_ID (falling back to the directory of the log file) and
// the User-Agent from HMW_SCANNER_USER_AGENT; that identity is sent on the request.
import path from 'node:path';

const argv = process.argv.slice(2);
const [methodArg, url] = argv;
if (!url) {
  console.error('usage: node probe.mjs <METHOD> <URL> [--header "k: v"] [--body JSON] [--head] [--max N]');
  process.exit(2);
}
const method = (methodArg || 'GET').toUpperCase();

const flags = { head: false, max: 4000, headers: {}, body: undefined };
for (let i = 2; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--head') flags.head = true;
  else if (a === '--max') flags.max = Number(argv[++i]);
  else if (a === '--body') flags.body = argv[++i];
  else if (a === '--header') {
    const h = argv[++i] || '';
    const k = h.indexOf(':');
    if (k > 0) flags.headers[h.slice(0, k).trim()] = h.slice(k + 1).trim();
  }
}

// ---- request log: opt-in, one row per probe, the worker's shape (worker/request-log.mjs) ----
const DEFAULT_SCANNER_UA = 'hackmywebsite.ai-scanner/0.3 (+https://hackmywebsite.ai/abuse)';
const REQUEST_LOG_FIELDS = ['ts', 'method', 'scheme', 'host', 'path', 'status', 'bytes', 'ms', 'ua', 'runId'];
let requestLogFile = null;
let requestLog = null;
// Every request must carry the scanner User-Agent the targets and the abuse desk see, whether or
// not this process writes the request log: with the egress proxy the worker logs centrally and
// leaves HMW_REQUEST_LOG unset.
const explicitUa = Object.keys(flags.headers).find((name) => name.toLowerCase() === 'user-agent');
const scannerUserAgent = String((explicitUa && flags.headers[explicitUa]) || process.env.HMW_SCANNER_USER_AGENT || DEFAULT_SCANNER_UA);
if (!explicitUa) flags.headers['user-agent'] = scannerUserAgent;
if (process.env.HMW_REQUEST_LOG) {
  try {
    requestLogFile = path.resolve(process.env.HMW_REQUEST_LOG);
    // The row must carry the run it belongs to and the User-Agent that is really sent.
    const runId = process.env.HMW_RUN_ID || path.basename(path.dirname(requestLogFile)) || 'unknown';
    const userAgent = scannerUserAgent;
    const target = new URL(url);
    requestLog = {
      ts: new Date().toISOString(),
      method: flags.head ? 'GET' : method,
      scheme: target.protocol.replace(/:$/, ''),
      host: target.host,
      path: target.pathname || '/',
      status: 0,
      bytes: 0,
      ms: 0,
      ua: userAgent,
      runId,
    };
  } catch {
    // A URL that cannot be parsed is not a request; any logging problem stays silent.
    requestLogFile = null;
    requestLog = null;
  }
}

/** Append the request log row. Best effort: a write failure never changes the probe. */
async function writeRequestLogRow() {
  if (!requestLogFile || !requestLog) return;
  try {
    const { appendFile } = await import('node:fs/promises');
    const line = `${JSON.stringify(Object.fromEntries(REQUEST_LOG_FIELDS.map((field) => [field, requestLog[field]])))}\n`;
    await appendFile(requestLogFile, line, { mode: 0o600 });
  } catch {}
}

const started = Date.now();
try {
  const res = await fetch(url, {
    method: flags.head ? 'GET' : method,
    headers: flags.headers,
    body: flags.body,
    redirect: 'follow',
  });
  const text = flags.head ? '' : await res.text();
  const ms = Date.now() - started;
  if (requestLog) {
    requestLog.status = res.status;
    requestLog.bytes = flags.head ? 0 : Buffer.byteLength(text, 'utf8');
    requestLog.ms = ms;
    await writeRequestLogRow();
  }
  const out = {
    status: res.status,
    finalUrl: res.url,
    ms,
    headers: Object.fromEntries(res.headers.entries()),
    body: text.slice(0, flags.max),
    bodyLength: text.length,
  };
  console.log(JSON.stringify(out, null, 2));
} catch (err) {
  const ms = Date.now() - started;
  if (requestLog) {
    requestLog.status = 0;
    requestLog.bytes = 0;
    requestLog.ms = ms;
    await writeRequestLogRow();
  }
  console.log(JSON.stringify({ error: String(err && err.message || err), ms }, null, 2));
  process.exit(1);
}
