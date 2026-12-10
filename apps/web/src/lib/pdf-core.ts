// A small PDF writer for text documents: the statement a signer signs and the record of it
// (src/lib/authorization-letter.ts). The web image holds no LibreOffice, no browser and no Python,
// so the route the worker takes for a report does not exist here, and a text document needs none
// of it: A4 pages, the three standard fonts every PDF reader has, lines and words.
//
// What it does not do: other scripts than Latin (the standard fonts hold Windows-1252 only),
// images and compression. A character it cannot write becomes its plain Latin letter where there
// is one and a question mark otherwise; `pdfLossy` says when that happened.
//
// The file is plain ASCII on purpose: every byte above 126 is written as an octal escape, so an
// offset in the file is an index in the string, and a test can read the text back.
//
// Only Node built-ins are imported here: the unit tests load this file directly
// (tests/unit/authorization-letter.test.mjs).

import { createHash } from "node:crypto";

// ---------------------------------------------------------------- characters

// Windows-1252 differs from Latin-1 only in 0x80 to 0x9f.
const CP1252_HIGH: Record<string, number> = {
  "€": 0x80, "‚": 0x82, "ƒ": 0x83, "„": 0x84, "…": 0x85, "†": 0x86, "‡": 0x87,
  "ˆ": 0x88, "‰": 0x89, "Š": 0x8a, "‹": 0x8b, "Œ": 0x8c, "Ž": 0x8e,
  "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "•": 0x95, "\u2013": 0x96, "\u2014": 0x97,
  "˜": 0x98, "™": 0x99, "š": 0x9a, "›": 0x9b, "œ": 0x9c, "ž": 0x9e, "Ÿ": 0x9f,
};

// Latin letters that do not fall apart into a letter and an accent.
const PLAIN_LETTERS: Record<string, string> = {
  "Ł": "L", "ł": "l", "Đ": "D", "đ": "d", "ı": "i", "İ": "I", "Ħ": "H", "ħ": "h",
  "Ŧ": "T", "ŧ": "t", "Ŋ": "N", "ŋ": "n", "ĸ": "k", "ſ": "s", "‐": "-", "‑": "-",
  "‒": "-", "―": "-", " ": " ", " ": " ", " ": " ", " ": " ", " ": " ",
};

function byteOf(char: string): number | null {
  const code = char.codePointAt(0) ?? 0;
  if (code >= 0x20 && code <= 0x7e) return code;
  if (code >= 0xa0 && code <= 0xff) return code;
  return CP1252_HIGH[char] ?? null;
}

/** The bytes of a text in Windows-1252, and whether a character had to be replaced. */
function encode(text: string): { bytes: number[]; lossy: boolean } {
  const bytes: number[] = [];
  let lossy = false;
  for (const char of text.normalize("NFC")) {
    const direct = byteOf(char);
    if (direct !== null) {
      bytes.push(direct);
      continue;
    }
    if (/\s/.test(char)) {
      bytes.push(0x20);
      continue;
    }
    lossy = true;
    // "š" is in the font, "ś" is not: write its letter without the accent.
    const plain = PLAIN_LETTERS[char] ?? char.normalize("NFD").replace(/\p{M}+/gu, "");
    const fallback = [...plain].map(byteOf);
    if (plain && fallback.every((byte) => byte !== null)) bytes.push(...(fallback as number[]));
    else bytes.push(0x3f);
  }
  return { bytes, lossy };
}

/** True when the document cannot show this text as it is written. */
export function pdfLossy(text: string): boolean {
  return encode(text).lossy;
}

/** A PDF string: parentheses and the backslash escaped, everything outside printable ASCII in octal. */
function pdfString(bytes: number[]): string {
  let out = "(";
  for (const byte of bytes) {
    if (byte === 0x28 || byte === 0x29 || byte === 0x5c) out += `\\${String.fromCharCode(byte)}`;
    else if (byte < 0x20 || byte > 0x7e) out += `\\${byte.toString(8).padStart(3, "0")}`;
    else out += String.fromCharCode(byte);
  }
  return `${out})`;
}

// --------------------------------------------------------------------- fonts

export type PdfFont = "regular" | "bold" | "mono";

const FONT_NAMES: Record<PdfFont, [id: string, base: string]> = {
  regular: ["F1", "Helvetica"],
  bold: ["F2", "Helvetica-Bold"],
  mono: ["F3", "Courier"],
};

// Advance widths in thousandths of the font size, for the codes 32 to 255 of Windows-1252.
// These are the metrics of the standard fonts (Adobe's AFM files); a reader that shows another
// face for Helvetica keeps them.
// prettier-ignore
const HELVETICA = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584,0,556,0,222,556,333,1000,556,556,333,1000,667,333,1000,0,611,0,0,222,222,333,333,350,556,1000,333,1000,500,333,944,0,500,667,278,333,556,556,556,556,260,556,333,737,370,556,584,333,737,333,400,584,333,333,333,556,537,278,333,333,365,556,834,834,834,611,667,667,667,667,667,667,1000,722,667,667,667,667,278,278,278,278,722,722,778,778,778,778,778,584,778,722,722,722,722,667,667,611,556,556,556,556,556,556,889,500,556,556,556,556,278,278,278,278,556,556,556,556,556,556,556,584,611,556,556,556,556,500,556,500];
// prettier-ignore
const HELVETICA_BOLD = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584,0,556,0,278,556,500,1000,556,556,333,1000,667,333,1000,0,611,0,0,278,278,500,500,350,556,1000,333,1000,556,333,944,0,500,667,278,333,556,556,556,556,280,556,333,737,370,556,584,333,737,333,400,584,333,333,333,611,556,278,333,333,365,556,834,834,834,611,722,722,722,722,722,722,1000,722,667,667,667,667,278,278,278,278,722,722,778,778,778,778,778,584,778,722,722,722,722,667,667,611,556,556,556,556,556,556,889,556,556,556,556,556,278,278,278,278,611,611,611,611,611,611,611,584,611,611,611,611,611,556,611,556];

function advance(font: PdfFont, byte: number): number {
  if (font === "mono") return 600;
  return (font === "bold" ? HELVETICA_BOLD : HELVETICA)[byte - 32] || 556;
}

/** The width of a text in points, as the document will write it. */
export function textWidth(text: string, font: PdfFont, size: number): number {
  let units = 0;
  for (const byte of encode(text).bytes) units += advance(font, byte);
  return (units * size) / 1000;
}

/** Break a text into lines that fit. A word longer than a line is cut where the line ends. */
export function wrapText(text: string, font: PdfFont, size: number, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  const push = (word: string) => {
    const candidate = line ? `${line} ${word}` : word;
    if (textWidth(candidate, font, size) <= width) {
      line = candidate;
      return;
    }
    if (line) lines.push(line);
    line = "";
    let rest = word;
    while (textWidth(rest, font, size) > width) {
      let cut = rest.length - 1;
      while (cut > 1 && textWidth(rest.slice(0, cut), font, size) > width) cut -= 1;
      lines.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    line = rest;
  };
  for (const word of text.split(/\s+/).filter(Boolean)) push(word);
  if (line) lines.push(line);
  return lines.length ? lines : [""];
}

/** One line that must fit: a text that is too wide loses its end and gets three dots. */
export function fitText(text: string, font: PdfFont, size: number, width: number): string {
  if (textWidth(text, font, size) <= width) return text;
  let cut = text.length;
  while (cut > 0 && textWidth(`${text.slice(0, cut).trimEnd()}...`, font, size) > width) cut -= 1;
  return `${text.slice(0, cut).trimEnd()}...`;
}

// -------------------------------------------------------------------- blocks

export type PdfBlock =
  /** The name of the document, with one line under it. */
  | { kind: "title"; text: string; sub?: string }
  /** The title of an article or a part. It never stands alone at the foot of a page. */
  | { kind: "heading"; text: string }
  | { kind: "paragraph"; text: string; muted?: boolean }
  /** A numbered clause: the number hangs in the margin of the text. */
  | { kind: "clause"; number: string; text: string }
  /** One line of a lettered list under a clause. */
  | { kind: "item"; marker: string; text: string }
  /** Rows of a label and its value. `mono` is for a value somebody compares character by character. */
  | { kind: "facts"; rows: Array<{ label: string; value: string; mono?: boolean }> }
  /** Lines to write on by hand, each behind its label. `tall` leaves room for a signature. One piece: never split over two pages. */
  | { kind: "fields"; intro?: string; rows: Array<{ label: string; tall?: boolean }> }
  | { kind: "space"; height: number }
  | { kind: "pageBreak" };

export type PdfDocument = {
  /** Shown as the title of the window and kept in the file's properties. */
  title: string;
  subject: string;
  author: string;
  /** The date in the file's properties. The same input gives the same file, byte for byte. */
  createdAt: Date;
  /** A two-letter language code for screen readers. */
  language: string;
  /** Top of the first page: the wordmark, split in two so the last part takes the one colour, and a line on the right. */
  brand: { name: string; accent: string; right: string };
  footer: {
    /** Left on every page, next to "Page 2 of 4". */
    line: string;
    /** A second line, in the fixed-width font: the checksum of the text. */
    mono?: string;
    /** A place for initials on every page. */
    initials?: string;
  };
  blocks: PdfBlock[];
};

// -------------------------------------------------------------------- layout

const PAGE = { width: 595.28, height: 841.89 };
const MARGIN = { left: 62, right: 62, top: 58, bottom: 78 };
const CONTENT_WIDTH = PAGE.width - MARGIN.left - MARGIN.right;
const BODY = 9.2;
const LEADING = 12.7;
const NUMBER_COLUMN = 30;
const ITEM_INDENT = 16;
const LABEL_COLUMN = 124;

const INK = "0.059 0.090 0.165";
const MUTED = "0.392 0.455 0.545";
const RULE = "0.796 0.835 0.882";
const ACCENT = "0.145 0.388 0.922";

const num = (value: number) => (Math.round(value * 100) / 100).toString();

class Pages {
  readonly pages: string[][] = [[]];
  /** The baseline of the next line, measured from the bottom of the page. */
  y = PAGE.height - MARGIN.top;

  private get ops() {
    return this.pages[this.pages.length - 1];
  }

  newPage() {
    this.pages.push([]);
    this.y = PAGE.height - MARGIN.top;
  }

  /** Start a new page when this much height is no longer free. */
  need(height: number) {
    if (this.y - height < MARGIN.bottom) this.newPage();
  }

  get atTop() {
    return this.y === PAGE.height - MARGIN.top;
  }

  text(x: number, y: number, text: string, font: PdfFont, size: number, colour = INK) {
    if (!text) return;
    this.ops.push(`BT /${FONT_NAMES[font][0]} ${num(size)} Tf ${colour} rg 1 0 0 1 ${num(x)} ${num(y)} Tm ${pdfString(encode(text).bytes)} Tj ET`);
  }

  line(x1: number, y1: number, x2: number, y2: number, width = 0.6, colour = RULE) {
    this.ops.push(`${num(width)} w ${colour} RG ${num(x1)} ${num(y1)} m ${num(x2)} ${num(y2)} l S`);
  }

  /** Wrapped lines from the current position. `keep` lines stay together at a page end. */
  flow(lines: string[], x: number, font: PdfFont, size: number, colour: string, leading: number, lead?: { x: number; text: string; font: PdfFont }) {
    lines.forEach((line, index) => {
      // No single first line at the foot of a page, and no single last line at the top of the next.
      const together = index === 0 && lines.length > 1 ? 2 : index === lines.length - 2 && lines.length > 2 ? 2 : 1;
      this.need(leading * together);
      if (index === 0 && lead) this.text(lead.x, this.y - size, lead.text, lead.font, size, colour);
      this.text(x, this.y - size, line, font, size, colour);
      this.y -= leading;
    });
  }
}

function layout(doc: PdfDocument): Pages {
  const pages = new Pages();
  const left = MARGIN.left;
  const right = PAGE.width - MARGIN.right;

  // The wordmark and the company, once.
  pages.text(left, pages.y - 12, doc.brand.name, "bold", 12);
  pages.text(left + textWidth(doc.brand.name, "bold", 12), pages.y - 12, doc.brand.accent, "bold", 12, ACCENT);
  pages.text(right - textWidth(doc.brand.right, "regular", 8.5), pages.y - 11, doc.brand.right, "regular", 8.5, MUTED);
  pages.y -= 22;
  pages.line(left, pages.y, right, pages.y);
  pages.y -= 22;

  for (const block of doc.blocks) {
    if (block.kind === "pageBreak") {
      if (!pages.atTop) pages.newPage();
    } else if (block.kind === "space") {
      if (!pages.atTop) pages.y -= block.height;
    } else if (block.kind === "title") {
      pages.flow(wrapText(block.text, "bold", 17, CONTENT_WIDTH), left, "bold", 17, INK, 21);
      if (block.sub) {
        pages.y -= 2;
        pages.flow(wrapText(block.sub, "regular", 10, CONTENT_WIDTH), left, "regular", 10, MUTED, 14);
      }
      pages.y -= 10;
    } else if (block.kind === "heading") {
      // The heading and the first two lines under it stay on one page.
      pages.need(10 + 15 + LEADING * 2);
      if (!pages.atTop) pages.y -= 10;
      pages.flow(wrapText(block.text, "bold", 10.5, CONTENT_WIDTH), left, "bold", 10.5, INK, 15);
      pages.y -= 2;
    } else if (block.kind === "paragraph") {
      pages.flow(wrapText(block.text, "regular", BODY, CONTENT_WIDTH), left, "regular", BODY, block.muted ? MUTED : INK, LEADING);
      pages.y -= 5;
    } else if (block.kind === "clause") {
      pages.flow(wrapText(block.text, "regular", BODY, CONTENT_WIDTH - NUMBER_COLUMN), left + NUMBER_COLUMN, "regular", BODY, INK, LEADING, { x: left, text: block.number, font: "regular" });
      pages.y -= 3;
    } else if (block.kind === "item") {
      const x = left + NUMBER_COLUMN + ITEM_INDENT;
      pages.flow(wrapText(block.text, "regular", BODY, right - x), x, "regular", BODY, INK, LEADING, { x: left + NUMBER_COLUMN, text: block.marker, font: "regular" });
      pages.y -= 2;
    } else if (block.kind === "facts") {
      // The values start in one column, wide enough for the longest label.
      const column = Math.max(LABEL_COLUMN, ...block.rows.map((row) => textWidth(row.label, "bold", BODY) + 12));
      for (const row of block.rows) {
        const font: PdfFont = row.mono ? "mono" : "regular";
        const size = row.mono ? 8.5 : BODY;
        pages.flow(wrapText(row.value, font, size, CONTENT_WIDTH - column), left + column, font, size, INK, LEADING, { x: left, text: row.label, font: "bold" });
        pages.y -= 2;
      }
      pages.y -= 6;
    } else if (block.kind === "fields") {
      const intro = block.intro ? wrapText(block.intro, "regular", BODY, CONTENT_WIDTH) : [];
      const height = intro.length * LEADING + 8 + block.rows.reduce((sum, row) => sum + (row.tall ? 58 : 27), 0);
      pages.need(height);
      pages.flow(intro, left, "regular", BODY, INK, LEADING);
      pages.y -= 8;
      for (const row of block.rows) {
        const rowHeight = row.tall ? 58 : 27;
        const base = pages.y - rowHeight + 7;
        pages.text(left, base + 2, row.label, "bold", BODY);
        pages.line(left + LABEL_COLUMN, base, right, base, 0.6, MUTED);
        pages.y -= rowHeight;
      }
      pages.y -= 6;
    }
  }
  return pages;
}

function footer(doc: PdfDocument, page: number, total: number): string[] {
  const pages = new Pages();
  const left = MARGIN.left;
  const right = PAGE.width - MARGIN.right;
  const top = MARGIN.bottom - 22;
  pages.line(left, top, right, top);
  const count = `Page ${page} of ${total}`;
  const countWidth = textWidth(count, "regular", 7.5);
  // A long host name must not run into the page number.
  pages.text(left, top - 13, fitText(doc.footer.line, "regular", 7.5, right - left - countWidth - 14), "regular", 7.5, MUTED);
  pages.text(right - countWidth, top - 13, count, "regular", 7.5, MUTED);
  if (doc.footer.mono) pages.text(left, top - 25, doc.footer.mono, "mono", 6.6, MUTED);
  if (doc.footer.initials) {
    const lineWidth = 56;
    pages.line(right - lineWidth, top - 27, right, top - 27, 0.6, MUTED);
    pages.text(right - lineWidth - 4 - textWidth(doc.footer.initials, "regular", 7.5), top - 25, doc.footer.initials, "regular", 7.5, MUTED);
  }
  return pages.pages[0];
}

// ---------------------------------------------------------------------- file

function pdfDate(date: Date): string {
  return `D:${date.toISOString().replace(/[-:T]/g, "").slice(0, 14)}Z`;
}

/** The document as a PDF file. */
export function renderPdf(doc: PdfDocument): Uint8Array {
  const laid = layout(doc);
  const total = laid.pages.length;
  const info = (value: string) => pdfString(encode(value).bytes);

  const objects: string[] = [];
  const add = (body: string) => objects.push(body);
  // 1: catalogue, 2: page tree, 3 to 5: fonts, 6: properties. Then two objects per page.
  const firstPage = 7;
  const kids = laid.pages.map((_, index) => `${firstPage + index * 2} 0 R`).join(" ");
  add(`<< /Type /Catalog /Pages 2 0 R /Lang ${info(doc.language)} /ViewerPreferences << /DisplayDocTitle true >> >>`);
  add(`<< /Type /Pages /Kids [${kids}] /Count ${total} >>`);
  for (const [, base] of Object.values(FONT_NAMES)) add(`<< /Type /Font /Subtype /Type1 /BaseFont /${base} /Encoding /WinAnsiEncoding >>`);
  add(
    `<< /Title ${info(doc.title)} /Subject ${info(doc.subject)} /Author ${info(doc.author)} /Creator ${info(doc.author)} /Producer ${info("hackmywebsite.ai")} /CreationDate (${pdfDate(doc.createdAt)}) >>`,
  );
  laid.pages.forEach((ops, index) => {
    const stream = [...ops, ...footer(doc, index + 1, total)].join("\n");
    add(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(PAGE.width)} ${num(PAGE.height)}] /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >> >> /Contents ${firstPage + index * 2 + 1} 0 R >>`,
    );
    add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });

  let file = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(file.length);
    file += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = file.length;
  const id = createHash("sha256").update(file).digest("hex").slice(0, 32);
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) file += `${String(offset).padStart(10, "0")} 00000 n \n`;
  file += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 6 0 R /ID [<${id}> <${id}>] >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(file, "latin1");
}

/** The number of pages a document takes. */
export function pageCount(doc: PdfDocument): number {
  return layout(doc).pages.length;
}

// ------------------------------------------------------------------- reading

/**
 * The text of a file this writer made, line by line and page by page, as a reader sees it: words
 * on one line are joined by a space. For tests and for nothing else: it reads no other PDF.
 */
const CP1252 = new TextDecoder("windows-1252");

export function pdfText(file: Uint8Array): string[] {
  const source = Buffer.from(file).toString("latin1");
  const pages: string[] = [];
  for (const stream of source.matchAll(/stream\n([\s\S]*?)\nendstream/g)) {
    const lines = new Map<string, Array<{ x: number; text: string }>>();
    for (const op of stream[1].matchAll(/1 0 0 1 (-?[\d.]+) (-?[\d.]+) Tm \(((?:\\.|[^\\)])*)\) Tj/g)) {
      const text = op[3].replace(/\\([0-7]{3})|\\(.)/g, (_, octal: string | undefined, char: string) => (octal ? CP1252.decode(Uint8Array.of(parseInt(octal, 8))) : char));
      const row = lines.get(op[2]) ?? [];
      row.push({ x: Number(op[1]), text });
      lines.set(op[2], row);
    }
    pages.push(
      [...lines.entries()]
        .sort(([a], [b]) => Number(b) - Number(a))
        .map(([, row]) => row.sort((a, b) => a.x - b.x).map((part) => part.text).join(" "))
        .join("\n"),
    );
  }
  return pages;
}
