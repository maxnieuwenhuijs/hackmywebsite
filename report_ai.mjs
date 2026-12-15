// report_ai.mjs - write the report content with the DeepSeek API.
// Usage: node report_ai.mjs <scan-dir> [--budget 0.30] [--model deepseek-flash|deepseek-v4-pro] [--allow-unverified]
// Requires verification.json from verify_claims.mjs; the per-finding verdicts are
// binding for status and wording. --allow-unverified is only for backfilling old scans.
// Writes content.<lang>.json next to findings.json. The HTML builder consumes it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { langByCode } from './i18n.mjs';
import { withoutOverclaims } from './no-overclaims.mjs';
import { translateJson } from './translate-json.mjs';

const dir = process.argv[2];
if (!dir) { console.error('usage: node report_ai.mjs <scan-dir>'); process.exit(2); }
const getFlag = (n, d) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : d; };
const BUDGET = Number(getFlag('budget', '0.30'));
const LANG = getFlag('lang', 'nl');
const MODEL = getFlag('model', process.env.DEEPSEEK_REPORT_MODEL || 'deepseek-flash');
const API_BASE = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '');
const API_URL = `${API_BASE}/chat/completions`;
const MAX_TOKENS = Math.min(64000, Math.max(2000, Number(process.env.DEEPSEEK_MAX_TOKENS || 16000)));
const LANG_INFO = langByCode(LANG);

function deepseekKey() {
  if (process.env.DEEPSEEK_API_KEY) return process.env.DEEPSEEK_API_KEY.trim();
  try {
    const yaml = fs.readFileSync(path.join(os.homedir(), '.dsh', '.credentials.yaml'), 'utf8');
    const match = yaml.match(/DEEPSEEK_API_KEY:\s*([^\s"']+)/);
    if (match) return match[1];
  } catch {}
  return '';
}

const KEY = deepseekKey();
if (!KEY) {
  console.error('DEEPSEEK_API_KEY is not set. Add it to the environment or ~/.dsh/.credentials.yaml.');
  process.exit(2);
}

// DeepSeek list prices per 1M tokens. Peak is 01:00-04:00 and 06:00-10:00 UTC on weekdays.
const DEEPSEEK_RATES = {
  'deepseek-flash': {
    cacheHit: { peak: 0.006, offPeak: 0.003 },
    input: { peak: 0.3, offPeak: 0.15 },
    output: { peak: 1.2, offPeak: 0.6 },
  },
  'deepseek-v4-pro': {
    cacheHit: { peak: 0.044, offPeak: 0.022 },
    input: { peak: 1.32, offPeak: 0.66 },
    output: { peak: 3.96, offPeak: 1.98 },
  },
};

function isPeak(date = new Date()) {
  const day = date.getUTCDay();
  if (day === 0 || day === 6) return false;
  const hour = date.getUTCHours();
  return (hour >= 1 && hour < 4) || (hour >= 6 && hour < 10);
}

function costOfUsage(usage, model = MODEL, at = new Date()) {
  const rates = DEEPSEEK_RATES[model] || DEEPSEEK_RATES['deepseek-flash'];
  const window = isPeak(at) ? 'peak' : 'offPeak';
  const hit = Number(usage?.prompt_cache_hit_tokens || 0);
  const miss = Number(usage?.prompt_cache_miss_tokens || Math.max(0, Number(usage?.prompt_tokens || 0) - hit));
  const output = Number(usage?.completion_tokens || 0);
  return (hit * rates.cacheHit[window] + miss * rates.input[window] + output * rates.output[window]) / 1e6;
}

const scan = JSON.parse(fs.readFileSync(path.join(dir, 'scan.json'), 'utf8'));
const data = JSON.parse(fs.readFileSync(path.join(dir, 'findings.json'), 'utf8'));

// A report is not done without the second opinion. verify_claims.mjs writes the
// per-finding verdicts; report_ai.mjs uses them as the source of truth for status
// and wording. --allow-unverified exists only to backfill old scans.
const verification = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'verification.json'), 'utf8')); } catch { return null; }
})();
if (!verification) {
  if (!process.argv.includes('--allow-unverified')) {
    console.error(`report_ai: verification.json is missing for ${dir}.`);
    console.error(`Run first: node evidence_build.mjs ${dir} && node verify_claims.mjs ${dir}`);
    console.error('Or pass --allow-unverified for a backfill run; the copy audit will still block publication.');
    process.exit(2);
  }
  console.warn('report_ai: no verification.json; writing without a second opinion (--allow-unverified)');
} else if ((data.findings || []).length && (!Array.isArray(verification.findings) || !verification.findings.length)) {
  console.error('report_ai: verification.json has no per-finding verdicts; rerun verify_claims.mjs');
  process.exit(2);
}

function mask(s) {
  return String(s || '')
    .replace(/([A-Za-z0-9._%+-])([A-Za-z0-9._%+-]*)@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g, (m, a, b, d) => a + '***@' + d)
    .replace(/\b(sk|pk|api|tok)[-_][A-Za-z0-9_-]{6,}/gi, '***')
    .replace(/\b[A-Fa-f0-9]{32,}\b/g, '***');
}

// compact evidence for the model: no tokens, masked addresses, trimmed bodies
const evidence = (data.findings || []).map((f, i) => ({
  n: i + 1,
  title: f.title,
  severity: f.severity,
  status: f.status,
  category: f.category,
  impact: mask(f.impact).slice(0, 400),
  request: mask(f.request).slice(0, 400),
  response: mask(f.response).slice(0, 700),
  rootCause: mask(f.rootCause).slice(0, 400),
  fix: mask(f.fix).slice(0, 400),
}));

const tested = (data.tested || []).slice(0, 60);
const writes = (data.writeActions || []).map((w) => ({ method: w.method, url: w.url, effect: w.effect, reverted: w.reverted }));

const verifiedByIndex = new Map((verification?.findings || []).map((f) => [Number(f.index), f]));
/** The verification line for one source finding, by its 1-based number. */
function verificationLineFor(n) {
  const f = (data.findings || [])[n - 1];
  if (!f) return '';
  const v = verifiedByIndex.get(n);
  if (!v) return `- [${n}] ${f.title}: GEEN TWEEDE MENING; schrijf als vermoedelijk of laat weg`;
  const flagLine = v.earnedFlags && v.earnedFlags.length
    ? `; door het doel teruggegeven testflag: ${v.earnedFlags.join(', ')}`
    : '; geen door het doel teruggegeven testflag (niet als bewijs noemen)';
  return `- [${n}] ${v.title}: verdict=${v.verdict}; verplichte status=${v.recommendedStatus}${v.verdict !== 'supported' ? '; noem expliciet wat niet is aangetoond' : ''}${flagLine}`;
}
const verificationLines = (data.findings || []).map((f, i) => verificationLineFor(i + 1)).join('\n');

const prompt = `Je schrijft een beveiligingsrapport in het ${LANG_INFO.ai.toUpperCase()} voor de eigenaar van een website.
${LANG === 'nl' ? '' : `CRITICAL LANGUAGE RULE: every string value in the JSON must be written in ${LANG_INFO.ai}. Do not write Dutch in titles, lede, risk, fix, cause, solution, note, plan, good, limits, glossary or next_text. Translate all of it.`}
De eigenaar is geen beveiligingsexpert. Schrijf op taalniveau B1: korte zinnen (maximaal 20 woorden),
je-vorm, actief, concreet. Nooit een em dash, nooit emoji's.

Doel: ${scan.url}
Scan: ${scan.id}, ${scan.steps} stappen, modus ${scan.mode || 'pentest'}.

BEVINDINGEN (bron, gebruik alleen wat hier staat):
${JSON.stringify(evidence, null, 1)}

VERIFICATIE TWEEDE MENING (leidend; onafhankelijke controle op de ruwe tool-output):
${verificationLines || '- geen verificatie beschikbaar: schrijf alles als vermoedelijk en claim geen resultaat'}

GETEST EN GOED AFGESLAGEN (voor sectie "Wat goed gaat"):
${JSON.stringify(tested.slice(0, 30))}

${writes.length ? 'GEWIJZIGDE TESTOBJECTEN (alleen jouw eigen testdata):\n' + JSON.stringify(writes) : ''}

Lever ALLEEN geldige JSON, geen uitleg eromheen, in exact deze vorm:
{
 "verdict_title": "max 8 woorden, het eindoordeel",
 "verdict_lede": "3 korte zinnen uitleg",
 "alert_title": "kort, alleen bij kritiek of hoog, anders leeg",
 "alert_text": "1 of 2 zinnen",
 "findings": [{
   "src_n": [1],
   "title": "uitkomst in gewone taal, geen techniek, max 10 woorden",
   "where": "de plek, bijvoorbeeld /admin/alerts",
   "sev": "kritiek|hoog|middel|laag|info",
   "status": "bevestigd|vermoedelijk|deels_bevestigd",
   "status_note": "alleen bij deels_bevestigd: wat is bevestigd en wat is vermoedelijk?",
   "ease": 1,
   "impact": 1,
   "lede": "Wat is er aan de hand? 1 tot 3 zinnen",
   "risk": "Wat kan er misgaan? 1 tot 3 zinnen, noem de AVG bij persoonsgegevens",
   "fix": "Wat moet er gebeuren? 1 tot 3 zinnen, met hoe je het test",
   "cause": "technische oorzaak, 1 zin",
   "solution": "technische oplossing, 1 zin",
   "note": "beoordelingszin: waarom deze schade en dit gemak"
 }],
 "plan": {
   "vandaag": [{"title": "werkwoord vooraan", "text": "max 2 zinnen", "refs": [1], "effort": "klein|middel|groot"}],
   "week": [],
   "maand": []
 },
 "good": [{"title": "wat goed ging", "text": "1 zin", "proof": "kort bewijs in mono"}],
 "limits": [{"title": "grens", "text": "1 zin"}],
 "glossary": [{"id": "term", "term": "Term", "def": "uitleg in gewone taal"}],
 "next_title": "de eerste klus",
 "next_text": "1 of 2 zinnen"
}

Regels:
- "src_n" is het nummer (of de nummers) van de bronbevinding(en) die je samenvat. Verzin geen
  nummers en sla geen bevinding over: elke bronbevinding moet in precies één item voorkomen.
  Voeg je twee punten samen, zet dan beide nummers in src_n.
- Twee bronbevindingen over hetzelfde endpoint en dezelfde oorzaak zijn samen één item: zet
  beide nummers in src_n. Maak geen tweede item voor dezelfde plek met hetzelfde probleem.
- Status: gebruik "deels_bevestigd" als de technische toegang of het gedrag is bevestigd,
  maar de impact of data-exposure niet. Zet in "status_note" precies wat bevestigd is en
  wat niet. Gebruik "bevestigd" alleen als het hele punt is aangetoond, inclusief impact.
  Gebruik "vermoedelijk" als ook de technische observatie niet is herhaald.
- De verificatie hierboven is leidend. Gebruik nooit "bevestigd" als de verplichte status
  anders is. Bij deels_bevestigd en vermoedelijk is status_note verplicht.
- Claim bij deels_bevestigd/vermoedelijk nooit een resultaat in de lede of risk. Schrijf
  "kan", "mogelijk" of "niet aangetoond" in dezelfde zin. Nooit "geeft een downloadbare
  bon terug" of vergelijkbare resultaatclaims als de impact niet is aangetoond.
- Bij verdict partial: beschrijf alleen wat is aangetoond (toegang of gedrag) en zeg
  expliciet dat de impact of data-exposure niet is aangetoond. Bij verdict unsupported:
  status vermoedelijk en geen resultaatclaims.
- Noem HMW-flags nooit in de tekst. Een flag telt alleen als bewijs als de verificatie
  hem als earned noemt.
- Als de bron zegt dat er geen echte klantdata is opgehaald, noem dat in risk en status_note.
- Rate limiting: als de bron een 429-reeks laat zien, zeg niet dat er geen limiter is.
  Benoem een omzeiling alleen als de bron die laat zien.
- Schade (impact): kritiek=5, hoog=4, middel=3, laag=2, info=1.
- Gemak (ease): begin 5 bij access-control/auth/pii, 4 bij injection/misconfig, 3 anders.
  Geen inlog nodig: +1 (max 5). Wel inlog nodig: -1. Vermoedelijk: -1.
- Voeg punten met dezelfde oorzaak samen tot een klus in het stappenplan.
- vandaag = kritiek en hoog, week = middel en klein werk, maand = de rest.
- Elke vakterm die je in lopende tekst gebruikt, krijgt een item in glossary met hetzelfde id.
- Verzin niets. Staat het niet in de bron, laat het weg.
- Masker persoonsgegevens al in je tekst: es***@live.nl. Nooit tokens of wachtwoorden.
- Noem nooit wat de scan, een pakket of hackmywebsite.ai kost: geen budget, bedrag, valuta,
  punten, credits of aantallen tokens van de scan. Een bedrag uit het bewijs van de site zelf,
  zoals een prijs of een factuur, mag wel.`;

// A report with many findings cannot be one JSON answer: the model's output limit cuts it off and
// a truncated answer is no JSON at all, so the whole gate blocked (a 200-finding pentest did
// exactly that). Above this threshold the findings are written in batches and the summary
// separately, then merged.
const REPORT_CHUNK = Math.max(5, Math.min(60, Number(process.env.REPORT_AI_CHUNK || 20)));
const allFindings = data.findings || [];

const WRITER_HEAD = `Je schrijft een beveiligingsrapport in het ${LANG_INFO.ai.toUpperCase()} voor de eigenaar van een website.
${LANG === 'nl' ? '' : `CRITICAL LANGUAGE RULE: every string value in the JSON must be written in ${LANG_INFO.ai}. Do not write Dutch in titles, lede, risk, fix, cause, solution, note, plan, good, limits, glossary or next_text. Translate all of it.`}
De eigenaar is geen beveiligingsexpert. Schrijf op taalniveau B1: korte zinnen (maximaal 20 woorden),
je-vorm, actief, concreet. Nooit een em dash, nooit emoji's.

Doel: ${scan.url}
Scan: ${scan.id}, ${scan.steps} stappen, modus ${scan.mode || 'pentest'}.`;

const FINDING_ITEM_SHAPE = `{
   "src_n": [1],
   "title": "uitkomst in gewone taal, geen techniek, max 10 woorden",
   "where": "de plek, bijvoorbeeld /admin/alerts",
   "sev": "kritiek|hoog|middel|laag|info",
   "status": "bevestigd|vermoedelijk|deels_bevestigd",
   "status_note": "alleen bij deels_bevestigd: wat is bevestigd en wat is vermoedelijk?",
   "ease": 1,
   "impact": 1,
   "lede": "Wat is er aan de hand? 1 tot 3 zinnen",
   "risk": "Wat kan er misgaan? 1 tot 3 zinnen, noem de AVG bij persoonsgegevens",
   "fix": "Wat moet er gebeuren? 1 tot 3 zinnen, met hoe je het test",
   "cause": "technische oorzaak, 1 zin",
   "solution": "technische oplossing, 1 zin",
   "note": "beoordelingszin: waarom deze schade en dit gemak"
 }`;

const FINDING_RULES = `- "src_n" is het nummer (of de nummers) van de bronbevinding(en) die je samenvat. Verzin geen
  nummers en sla geen bevinding over: elke bronbevinding moet in precies één item voorkomen.
  Voeg je twee punten samen, zet dan beide nummers in src_n.
- Twee bronbevindingen over hetzelfde endpoint en dezelfde oorzaak zijn samen één item: zet
  beide nummers in src_n. Maak geen tweede item voor dezelfde plek met hetzelfde probleem.
- Status: gebruik "deels_bevestigd" als de technische toegang of het gedrag is bevestigd,
  maar de impact of data-exposure niet. Zet in "status_note" precies wat bevestigd is en
  wat niet. Gebruik "bevestigd" alleen als het hele punt is aangetoond, inclusief impact.
  Gebruik "vermoedelijk" als ook de technische observatie niet is herhaald.
- De verificatie hierboven is leidend. Gebruik nooit "bevestigd" als de verplichte status
  anders is. Bij deels_bevestigd en vermoedelijk is status_note verplicht.
- Claim bij deels_bevestigd/vermoedelijk nooit een resultaat in de lede of risk. Schrijf
  "kan", "mogelijk" of "niet aangetoond" in dezelfde zin. Nooit "geeft een downloadbare
  bon terug" of vergelijkbare resultaatclaims als de impact niet is aangetoond.
- Bij verdict partial: beschrijf alleen wat is aangetoond (toegang of gedrag) en zeg
  expliciet dat de impact of data-exposure niet is aangetoond. Bij verdict unsupported:
  status vermoedelijk en geen resultaatclaims.
- Noem HMW-flags nooit in de tekst. Een flag telt alleen als bewijs als de verificatie
  hem als earned noemt.
- Als de bron zegt dat er geen echte klantdata is opgehaald, noem dat in risk en status_note.
- Rate limiting: als de bron een 429-reeks laat zien, zeg niet dat er geen limiter is.
  Benoem een omzeiling alleen als de bron die laat zien.
- Schade (impact): kritiek=5, hoog=4, middel=3, laag=2, info=1.
- Gemak (ease): begin 5 bij access-control/auth/pii, 4 bij injection/misconfig, 3 anders.
  Geen inlog nodig: +1 (max 5). Wel inlog nodig: -1. Vermoedelijk: -1.
- Verzin niets. Staat het niet in de bron, laat het weg.
- Masker persoonsgegevens al in je tekst: es***@live.nl. Nooit tokens of wachtwoorden.
- Noem nooit wat de scan, een pakket of hackmywebsite.ai kost: geen budget, bedrag, valuta,
  punten, credits of aantallen tokens van de scan. Een bedrag uit het bewijs van de site zelf,
  zoals een prijs of een factuur, mag wel.`;

function batchPrompt(start, end) {
  const slice = evidence.slice(start, end);
  const lines = [];
  for (let n = start + 1; n <= end; n += 1) lines.push(verificationLineFor(n));
  return `${WRITER_HEAD}

BEVINDINGEN ${start + 1} TOT EN MET ${end} (bron, gebruik alleen wat hier staat):
${JSON.stringify(slice, null, 1)}

VERIFICATIE TWEEDE MENING (leidend; onafhankelijke controle op de ruwe tool-output):
${lines.join('\n') || '- geen verificatie beschikbaar: schrijf alles als vermoedelijk en claim geen resultaat'}

Lever ALLEEN geldige JSON, geen uitleg eromheen, in exact deze vorm:
{
 "findings": [${FINDING_ITEM_SHAPE}]
}

Regels:
${FINDING_RULES}`;
}

function summaryPrompt() {
  const digest = allFindings
    .map((f, i) => {
      const v = verifiedByIndex.get(i + 1);
      return `- [${i + 1}] (${String(f.severity || 'info')}) ${String(f.title || '')} — verplichte status ${v?.recommendedStatus || 'vermoedelijk'} (verdict ${v?.verdict || 'geen tweede mening'})`;
    })
    .join('\n');
  return `${WRITER_HEAD}

Er zijn ${allFindings.length} bevindingen. Elke bevinding is al in een apart deel beschreven; gebruik deze lijst voor het eindoordeel en het stappenplan. Verzin geen nummers:
${digest}

GETEST EN GOED AFGESLAGEN (voor sectie "Wat goed gaat"):
${JSON.stringify(tested.slice(0, 30))}

${writes.length ? 'GEWIJZIGDE TESTOBJECTEN (alleen jouw eigen testdata):\n' + JSON.stringify(writes) : ''}

Lever ALLEEN geldige JSON, geen uitleg eromheen, in exact deze vorm:
{
 "verdict_title": "max 8 woorden, het eindoordeel",
 "verdict_lede": "3 korte zinnen uitleg",
 "alert_title": "kort, alleen bij kritiek of hoog, anders leeg",
 "alert_text": "1 of 2 zinnen",
 "plan": {
   "vandaag": [{"title": "werkwoord vooraan", "text": "max 2 zinnen", "refs": [1], "effort": "klein|middel|groot"}],
   "week": [],
   "maand": []
 },
 "good": [{"title": "wat goed ging", "text": "1 zin", "proof": "kort bewijs in mono"}],
 "limits": [{"title": "grens", "text": "1 zin"}],
 "glossary": [{"id": "term", "term": "Term", "def": "uitleg in gewone taal"}],
 "next_title": "de eerste klus",
 "next_text": "1 of 2 zinnen"
}

Regels:
- "refs" in het stappenplan zijn nummers van de bevindingen uit de lijst hierboven (de [n]-nummers). Verzin geen nummers.
- Voeg punten met dezelfde oorzaak samen tot een klus in het stappenplan.
- vandaag = kritiek en hoog, week = middel en klein werk, maand = de rest.
- Elke vakterm die je in lopende tekst gebruikt, krijgt een item in glossary met hetzelfde id.
- Verzin niets. Staat het niet in de bron, laat het weg.
- Noem nooit wat de scan, een pakket of hackmywebsite.ai kost: geen budget, bedrag, valuta,
  punten, credits of aantallen tokens van de scan.`;
}

let attempts = 0;

function parseReport(text) {
  const block = [...String(text).matchAll(/```(?:json)?\s*\n([\s\S]*?)```/g)].map((m) => m[1]).pop();
  try { return JSON.parse(block || String(text).slice(text.indexOf('{'), text.lastIndexOf('}') + 1)); } catch { return null; }
}

function save(json, spent, usage, model) {
  json.generatedBy = 'deepseek-api';
  json.provider = 'deepseek';
  json.model = model || MODEL;
  json.costUsd = Number(spent.toFixed(6));
  json.usage = usage || undefined;
  json.reportBudgetUsd = BUDGET;
  fs.writeFileSync(path.join(dir, "content." + LANG + ".json"), JSON.stringify(json, null, 2));
  console.log(`content.` + LANG + `.json written: ${json.findings?.length || 0} findings, ${json.model}, ${usage?.prompt_tokens || 0} in / ${usage?.completion_tokens || 0} out, cost $${spent.toFixed(4)}, attempts ${attempts}`);
}

async function runModel(text, extra = '') {
  attempts += 1;
  const payload = {
    model: MODEL,
    messages: [
      {
        role: 'system',
        content: `You are a security report writer. Write every user-facing string in ${LANG_INFO.ai}. Return only a valid JSON object matching the requested schema. No markdown, no prose and no code fences. Never invent findings, tokens or personal data. Never mention what the scan costs, its budget or token counts.`,
      },
      { role: 'user', content: text + extra },
    ],
    response_format: { type: 'json_object' },
    thinking: { type: 'disabled' },
    temperature: 0.2,
    max_tokens: MAX_TOKENS,
    stream: false,
  };

  try {
    const response = await fetch(API_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(240000),
    });
    const raw = await response.text();
    if (!response.ok) {
      console.error(`DeepSeek API returned ${response.status}: ${raw.slice(0, 400)}`);
      return { json: null, spent: 0, usage: null, model: MODEL, text: '' };
    }
    const body = JSON.parse(raw);
    const content = body.choices?.[0]?.message?.content;
    const usage = body.usage || {};
    const spent = costOfUsage(usage, body.model || MODEL);
    const outputText = typeof content === 'string' ? content : '';
    if (spent > BUDGET) console.warn(`report cost $${spent.toFixed(4)} exceeded budget $${BUDGET.toFixed(2)}`);
    return { json: parseReport(outputText), spent, usage, model: body.model || MODEL, text: outputText };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`DeepSeek request failed: ${message}`);
    return { json: null, spent: 0, usage: null, model: MODEL, text: '' };
  }
}

// The writer may still return a stronger status than the verifier allows. The
// verification is binding, so clamp the status and ensure a status_note exists before
// the copy audit sees the file. This keeps the gate honest even when the model ignores
// the prompt.
const STATUS_RANK = { vermoedelijk: 1, deels_bevestigd: 2, bevestigd: 3 };
const STATUS_BY_RANK = { 1: 'vermoedelijk', 2: 'deels_bevestigd', 3: 'bevestigd' };
const CLAMP_NOTES = {
  nl: { deels_bevestigd: 'De technische route is bevestigd; de impact of data-exposure is niet aangetoond.', vermoedelijk: 'Nog niet bevestigd; alleen een vermoeden.' },
  en: { deels_bevestigd: 'The technical route is confirmed; the impact or data exposure is not demonstrated.', vermoedelijk: 'Not confirmed yet; only suspected.' },
  de: { deels_bevestigd: 'Der technische Weg ist bestätigt; die Auswirkung oder Datenexposition ist nicht nachgewiesen.', vermoedelijk: 'Noch nicht bestätigt; nur ein Verdacht.' },
  fr: { deels_bevestigd: 'La voie technique est confirmée ; l\'impact ou l\'exposition des données n\'est pas démontré.', vermoedelijk: 'Pas encore confirmé ; seulement suspecté.' },
  es: { deels_bevestigd: 'La vía técnica está confirmada; el impacto o la exposición de datos no está demostrado.', vermoedelijk: 'Aún no confirmado; solo sospechoso.' },
  pt: { deels_bevestigd: 'A via técnica está confirmada; o impacto ou a exposição de dados não está demonstrado.', vermoedelijk: 'Ainda não confirmado; apenas suspeito.' },
  it: { deels_bevestigd: 'La via tecnica è confermata; l\'impatto o l\'esposizione dei dati non è dimostrato.', vermoedelijk: 'Non ancora confermato; solo sospetto.' },
  zh: { deels_bevestigd: '技术路径已确认；影响或数据暴露尚未证实。', vermoedelijk: '尚未确认；仅为推测。' },
};
function clampToVerification(json) {
  const notes = CLAMP_NOTES[LANG] || CLAMP_NOTES.en;
  const byIndex = new Map((verification?.findings || []).map((f) => [Number(f.index), f]));
  let changed = 0;
  for (const item of Array.isArray(json?.findings) ? json.findings : []) {
    const sources = (Array.isArray(item.src_n) ? item.src_n : [])
      .map(Number)
      .map((n) => byIndex.get(n))
      .filter(Boolean);
    if (!sources.length) continue;
    const allowedRank = Math.min(...sources.map((source) => STATUS_RANK[String(source.recommendedStatus || '').toLowerCase()] || 1));
    const saidRank = STATUS_RANK[String(item.status || '').toLowerCase()] || 0;
    const nextStatus = STATUS_BY_RANK[Math.min(saidRank || 3, allowedRank)];
    if (saidRank === 0 || saidRank > allowedRank) {
      item.status = nextStatus;
      changed += 1;
    }
    if (item.status !== 'bevestigd' && !String(item.status_note || '').trim()) {
      item.status_note = notes[item.status] || notes.deels_bevestigd;
      changed += 1;
    }
  }
  // The audit also refuses a point that is not confirmed but says what somebody gets, without a word of doubt.
  for (const item of Array.isArray(json?.findings) ? json.findings : []) {
    if (String(item.status || '').toLowerCase() === 'bevestigd') continue;
    for (const field of ['lede', 'risk']) {
      const softer = withoutOverclaims(item[field], LANG);
      if (softer === String(item[field] || '')) continue;
      item[field] = softer;
      changed += 1;
    }
  }
  if (changed) console.log(`report_ai: clamped status/note fields to the verification (${changed} change${changed === 1 ? '' : 's'})`);
  return json;
}

function sumUsage(list) {
  const total = { prompt_tokens: 0, completion_tokens: 0, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 0 };
  for (const usage of list) {
    if (!usage) continue;
    for (const key of Object.keys(total)) total[key] += Number(usage[key] || 0);
  }
  return total;
}

async function ask(promptText, label) {
  let result = await runModel(promptText);
  if (!result.json) {
    // one retry: a truncated or chatty reply should not cost the whole language
    console.error(`first attempt returned no JSON (${label}), retrying once`);
    result = await runModel(promptText, '\n\nIMPORTANT: return ONLY the JSON object. No prose, no markdown fence.');
  }
  return result;
}

(async () => {
  let result;
  if (allFindings.length > REPORT_CHUNK) {
    // The report is written in parts: one answer with every finding is truncated by the output
    // limit, and a truncated answer is no JSON at all (then the whole gate blocks).
    const parts = [];
    for (let start = 0; start < allFindings.length; start += REPORT_CHUNK) {
      const end = Math.min(allFindings.length, start + REPORT_CHUNK);
      const part = await ask(batchPrompt(start, end), `findings ${start + 1}-${end}`);
      if (!part.json || !Array.isArray(part.json.findings)) {
        console.error(`DeepSeek did not return valid findings JSON for ${start + 1}-${end}`);
        process.exit(1);
      }
      parts.push(part);
    }
    const summary = await ask(summaryPrompt(), 'summary');
    if (!summary.json || typeof summary.json !== 'object') {
      console.error('DeepSeek did not return valid summary JSON');
      process.exit(1);
    }
    result = {
      json: { ...summary.json, findings: parts.flatMap((part) => part.json.findings) },
      spent: parts.reduce((sum, part) => sum + part.spent, summary.spent),
      usage: sumUsage([...parts.map((part) => part.usage), summary.usage]),
      model: summary.model,
    };
    console.log(`report_ai: ${allFindings.length} findings in ${parts.length} batches + summary`);
  } else {
    result = await ask(prompt, 'report');
    if (!result.json) {
      console.error('DeepSeek did not return valid report JSON after 2 attempts');
      process.exit(1);
    }
  }
  if (LANG !== 'nl') {
    // The writer sometimes keeps Dutch when the prompt is Dutch. A dedicated JSON
    // translation pass is deterministic and keeps the evidence fields untouched.
    try {
      const source = result.json;
      const translated = await translateJson(source, { language: LANG, model: MODEL, apiKey: KEY });
      const fixed = translated.value;
      if (Array.isArray(fixed.findings) && Array.isArray(source.findings)) {
        for (let i = 0; i < fixed.findings.length; i++) {
          if (!source.findings[i]) continue;
          fixed.findings[i].sev = source.findings[i].sev;
          fixed.findings[i].status = source.findings[i].status;
          fixed.findings[i].src_n = source.findings[i].src_n;
          fixed.findings[i].ease = source.findings[i].ease;
          fixed.findings[i].impact = source.findings[i].impact;
        }
      }
      result.json = fixed;
      result.spent += translated.costUsd;
      result.usage = translated.usage || result.usage;
      console.error(`translated report content to ${LANG_INFO.ai} for $${translated.costUsd.toFixed(4)}`);
    } catch (error) {
      console.error(`report translation failed, keeping the source language: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  result.json = clampToVerification(result.json);
  save(result.json, result.spent, result.usage, result.model);
})();

