#!/usr/bin/env node
// The Overseer records one verdict per finding here, in the file the harness reads.
//
//   node verdict.mjs --batch <<'EOF'
//   F-01|PROVEN|what you re-proved|GET /path - 200 - raw body fragment
//   F-02|PARTIAL|what is missing|
//   F-03|REJECTED|what fell apart|
//   EOF
//
// One line per finding, shape: <findingId>|<PROVEN|PARTIAL|REJECTED>|<why>|<reproduced>
// The tool appends, so a pass can run it as often as it needs. A malformed line is refused
// without touching the good ones, which is why no finding is lost to a broken JSON block.
import fs from 'node:fs';
import path from 'node:path';

const VALID = new Set(['PROVEN', 'PARTIAL', 'REJECTED', 'UNAUDITED']);
const file = process.env.HMW_VERDICTS || path.join(process.cwd(), 'overseer-verdicts.jsonl');

function parseLine(line) {
  const parts = String(line).split('|').map((part) => part.trim());
  if (parts.length < 3) return { error: 'expected <findingId>|<verdict>|<why>' };
  const [findingId, verdictRaw, why, ...reproduced] = parts;
  const verdict = String(verdictRaw || '').toUpperCase();
  if (!findingId) return { error: 'missing finding id' };
  if (!VALID.has(verdict)) return { error: `unknown verdict ${verdictRaw}` };
  return { findingId, verdict, why: why || '', reproduced: reproduced.join(' | ') };
}

function append(rows) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, rows.map((row) => JSON.stringify(row) + '\n').join(''), 'utf8');
}

const argv = process.argv.slice(2);
const rows = [];
const errors = [];

if (argv.includes('--batch')) {
  const input = fs.readFileSync(0, 'utf8');
  for (const raw of input.split('\n')) {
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
  console.error('usage: node verdict.mjs --batch <<EOF ... EOF   (or: node verdict.mjs F-01 PROVEN "why")');
  process.exit(2);
}

if (rows.length) append(rows);
console.log(`accepted ${rows.length}, rejected ${errors.length} (${file})`);
for (const error of errors.slice(0, 10)) console.error(`REJECTED: ${error}`);
if (errors.length) process.exitCode = 1;
