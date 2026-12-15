// pdf.mjs - makes the PDF of a finished report: a composed A4 document, not a print of the web page.
//
//   node report-kit/pdf.mjs <rapport.html> <out.pdf>     write the document beside the report
//   node report-kit/pdf.mjs --embed <rapport.html>       put the document inside the report file
//
// The PDF is set from the finished report (the same words in the same language) by the code in
// report-kit/pdf/: its own reader, fonts, line breaking, page layout and PDF writer. No browser and
// no other program is needed, so it runs wherever the worker runs.
//
// With --embed the document travels inside the report as a block of data a browser never runs.
// The report's own "save as PDF" button and the delivery page hand that file out. A report without
// the block keeps working: the button then prints the page, as before.
//
// Exit codes: 0 written, 1 something went wrong, 2 wrong use, 3 this report gets no document (a
// language the fonts of the document do not have, or a report that would grow too large with it).
// After 1 and 3 the report file is as it was.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Font } from './pdf/font.mjs';
import { composePdf, PdfError, PDF_LANGS, RULES } from './pdf/compose.mjs';

export { PdfError, PDF_LANGS, RULES };

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FONT_DIR = path.join(HERE, 'fonts', 'pdf');
// the first font of a family that has a character shows it
const FAMILIES = {
  body: ['inter-400', 'inter-400-ext'],
  bold: ['inter-600', 'inter-600-ext'],
  display: ['fraunces-600', 'fraunces-600-ext'],
  mono: ['geist-mono-400', 'geist-mono-400-ext'],
};

let loaded = null;
function fonts() {
  if (loaded) return loaded;
  const made = {};
  for (const [family, names] of Object.entries(FAMILIES)) {
    made[family] = names.map((name) => new Font(new Uint8Array(fs.readFileSync(path.join(FONT_DIR, `${name}.ttf`))), name));
  }
  loaded = made;
  return loaded;
}

/**
 * Sets a finished report as a PDF document.
 * @param {string} html the report as the customer gets it
 * @param {{ date?: Date }} [options] the date written into the file; the same date and the same report give the same bytes
 * @returns {{ bytes: Uint8Array, pages: number, findings: number, lang: string, host: string, shortened: boolean, missing: string[], text: string[] }}
 * @throws {PdfError} with code "input", "unsupported" or "layout" when no document can be made
 */
export function makePdf(html, options = {}) {
  return composePdf(withoutPdf(html), fonts(), options);
}

// ------------------------------------------------------------------------ inside the report

export const PDF_BLOCK_ID = 'hmw-pdf';
/** A report with its document inside stays under what the portal takes for one report (25 MB). */
export const MAX_REPORT_BYTES = 24 * 1024 * 1024;
const BLOCK = /<script type="application\/pdf" id="hmw-pdf"[^>]*>[\s\S]*?<\/script>\s*/g;

/** The report without a document inside it. */
export const withoutPdf = (html) => String(html).replace(BLOCK, '');

/**
 * The report with the document inside it: a block of data just before the end of the page.
 * @param {string} html
 * @param {Uint8Array} bytes the PDF
 * @param {string} name the file name a reader gets
 */
export function embedPdf(html, bytes, name) {
  const clean = withoutPdf(html);
  const safeName = String(name || 'report.pdf').replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 120);
  const block = `<script type="application/pdf" id="${PDF_BLOCK_ID}" data-name="${safeName}">${Buffer.from(bytes).toString('base64')}</script>\n`;
  const at = clean.lastIndexOf('</body>');
  return at < 0 ? clean + block : clean.slice(0, at) + block + clean.slice(at);
}

/** The document inside a report, or null. */
export function embeddedPdf(html) {
  const match = /<script type="application\/pdf" id="hmw-pdf"(?: data-name="([^"]*)")?[^>]*>([A-Za-z0-9+/=\s]*)<\/script>/.exec(String(html));
  if (!match) return null;
  const bytes = new Uint8Array(Buffer.from(match[2], 'base64'));
  if (bytes.length < 5 || Buffer.from(bytes.subarray(0, 5)).toString('latin1') !== '%PDF-') return null;
  return { name: match[1] || 'report.pdf', bytes };
}

/** The file name of the document of a report about this site. */
export const pdfName = (host) => `hackmywebsite-${String(host || 'report').toLowerCase().replace(/[^a-z0-9.-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 80) || 'report'}.pdf`;

// ------------------------------------------------------------------------ command line

function main(argv) {
  const embed = argv[0] === '--embed';
  const args = embed ? argv.slice(1) : argv;
  const [input, output] = args;
  if (!input || (!embed && !output)) {
    console.error('usage: node report-kit/pdf.mjs <rapport.html> <out.pdf>\n       node report-kit/pdf.mjs --embed <rapport.html>');
    return 2;
  }
  const html = fs.readFileSync(input, 'utf8');
  let made;
  try {
    made = makePdf(html);
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    console.error(error.message);
    return error.code === 'unsupported' ? 3 : 1;
  }
  if (embed) {
    const next = embedPdf(html, made.bytes, pdfName(made.host));
    if (Buffer.byteLength(next) > MAX_REPORT_BYTES) {
      console.error('pdf: the report would be too large with the document inside it');
      return 3;
    }
    // first a file beside it, then one move: a reader never finds half a report
    const beside = `${input}.pdf-tmp`;
    fs.writeFileSync(beside, next);
    fs.renameSync(beside, input);
  } else {
    fs.writeFileSync(output, made.bytes);
  }
  console.log(`pdf: ${made.pages} pages, ${made.findings} findings, ${made.bytes.length} bytes${made.shortened ? ', evidence shortened' : ''}${embed ? ', inside the report' : ''}`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`pdf: ${error.message}`);
    process.exitCode = 1;
  }
}
