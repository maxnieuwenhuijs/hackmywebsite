import fs from 'node:fs';
import path from 'node:path';

// The gate's structured output, validated here and nowhere else: a broken block is refused at
// write time and retried by the agent, so the harness only ever reads valid JSON.
const VALID = new Set(['PROVEN', 'PARTIAL', 'REJECTED', 'UNAUDITED', 'DUPLICATE']);
const verdictFile = process.env.HMW_VERDICTS || path.join(process.cwd(), 'overseer-verdicts.jsonl');
const metaFile = process.env.HMW_OVERSEER_META || path.join(process.cwd(), 'overseer-meta.json');

function parseLine(line) {
  const parts = String(line).split('|').map((part) => part.trim());
  if (parts.length < 3) return { error: 'expected <findingId>|<verdict>|<why>' };
  const [findingId, verdictRaw, why, ...reproduced] = parts;
  if (!findingId) return { error: 'missing finding id' };
  const raw = String(verdictRaw || '').trim().toUpperCase();
  // DUPLICATE names the primary finding it is folded into: "DUPLICATE F-03", "DUPLICATE OF F-03"
  // or "DUPLICATE:F-03". Without a primary id the line is refused; a duplicate always has one.
  const duplicate = raw.match(/^DUPLICATE(?:\s*(?:OF\s+|:\s*)?(F-\d+))?$/);
  if (duplicate) {
    const duplicateOf = duplicate[1] || '';
    if (!duplicateOf) return { error: 'DUPLICATE needs the primary finding id, e.g. DUPLICATE F-03' };
    return { findingId, verdict: 'DUPLICATE', duplicateOf, why: why || '', reproduced: reproduced.join(' | ') };
  }
  if (!VALID.has(raw)) return { error: `unknown verdict ${verdictRaw}` };
  return { findingId, verdict: raw, why: why || '', reproduced: reproduced.join(' | ') };
}

function append(rows) {
  fs.mkdirSync(path.dirname(verdictFile), { recursive: true });
  fs.appendFileSync(verdictFile, rows.map((row) => JSON.stringify(row) + '\n').join(''), 'utf8');
}

function readStdin() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function meta(input) {
  let parsed = null;
  try {
    parsed = JSON.parse(input);
  } catch (err) {
    console.error(`invalid JSON: ${err.message}`);
    return 1;
  }
  const overseer = parsed && typeof parsed.overseer === 'object' && parsed.overseer ? parsed.overseer : {};
  const summary = overseer.summary === undefined ? '' : overseer.summary;
  if (typeof summary !== 'string') {
    console.error('invalid JSON: overseer.summary must be a string');
    return 1;
  }
  const penalties = overseer.penalties === undefined ? [] : overseer.penalties;
  if (!Array.isArray(penalties) || penalties.some((p) => !p || typeof p.agent !== 'string' || typeof p.reason !== 'string')) {
    console.error('invalid JSON: overseer.penalties must be a list of {agent, reason, terminate}');
    return 1;
  }
  const list = (value, name) => {
    const out = value === undefined ? [] : value;
    if (!Array.isArray(out) || out.some((v) => typeof v !== 'string')) {
      console.error(`invalid JSON: ${name} must be a list of strings`);
      return null;
    }
    return out;
  };
  const thoughts = list(parsed.thoughts, 'thoughts');
  const tested = list(parsed.tested, 'tested');
  if (thoughts === null || tested === null) return 1;
  const out = {
    overseer: {
      summary,
      penalties: penalties.map((p) => ({ agent: p.agent, reason: p.reason, terminate: p.terminate === true })),
    },
    thoughts,
    tested,
  };
  fs.mkdirSync(path.dirname(metaFile), { recursive: true });
  fs.writeFileSync(metaFile, JSON.stringify(out, null, 2), 'utf8');
  console.log(`meta accepted (${metaFile}): ${penalties.length} penalties, ${thoughts.length} thoughts, ${tested.length} tested`);
  return 0;
}

const argv = process.argv.slice(2);

if (argv.includes('--meta')) {
  process.exit(meta(readStdin()));
}

const rows = [];
const errors = [];

if (argv.includes('--batch')) {
  for (const raw of readStdin().split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const parsed = parseLine(line);
    if (parsed.error) errors.push(`${line.slice(0, 80)} -> ${parsed.error}`);
    else rows.push(parsed);
  }
} else if (argv.length) {
  const parsed = parseLine(argv.join('|'));
  if (parsed.error) errors.push(`${argv.join(' ').slice(0, 80)} -> ${parsed.error}`);
  else rows.push(parsed);
} else {
  console.error('usage: node verdict.mjs --batch   (id|verdict|why|reproduced, one per line; verdict: PROVEN|PARTIAL|REJECTED|DUPLICATE F-xx)');
  console.error('       node verdict.mjs --meta    (the JSON summary block on stdin)');
  console.error('       node verdict.mjs F-01 PROVEN "why"');
  process.exit(2);
}

if (rows.length) append(rows);
console.log(`accepted ${rows.length}, rejected ${errors.length} (${verdictFile})`);
for (const error of errors.slice(0, 10)) console.error(`REJECTED: ${error}`);
if (errors.length) process.exitCode = 1;
