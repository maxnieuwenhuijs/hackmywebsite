// writer.mjs - writes a PDF file: pages, drawings, text in embedded fonts, links and bookmarks.
//
// This is the lowest layer of the PDF maker. It knows the file format and nothing about a report.
// A page is drawn in points from its top left corner, y downwards, as a designer measures; the
// conversion to the PDF's own bottom-left system happens here.
//
// Text is set glyph by glyph in fonts that travel inside the file (only the glyphs in use), with a
// map back to Unicode so a reader can select, search and copy it.

import zlib from 'node:zlib';
import { createHash } from 'node:crypto';

// ------------------------------------------------------------------------ small things

/** A number as a PDF wants it: at most three decimals, no exponent, no trailing zeros. */
export const num = (value) => {
  if (!Number.isFinite(value)) return '0';
  const rounded = Math.round(value * 1000) / 1000;
  return Object.is(rounded, -0) ? '0' : String(rounded);
};

const hex4 = (value) => value.toString(16).toUpperCase().padStart(4, '0');

/** '#155DFC' as the three numbers of a PDF colour. */
export function rgb(colour) {
  const text = String(colour || '#000000').replace('#', '');
  const full = text.length === 3 ? [...text].map((ch) => ch + ch).join('') : text.padEnd(6, '0');
  return [0, 2, 4].map((at) => num(parseInt(full.slice(at, at + 2), 16) / 255)).join(' ');
}

/** A text for the properties of the file or a bookmark: plain where it can be, UTF-16 where it must. */
export function pdfText(value) {
  const text = String(value ?? '');
  if (/^[\x20-\x7e]*$/.test(text)) return `(${text.replace(/[\\()]/g, '\\$&')})`;
  let out = 'FEFF';
  for (let i = 0; i < text.length; i++) out += hex4(text.charCodeAt(i));
  return `<${out}>`;
}

const pdfDate = (date) => `(D:${date.toISOString().replace(/[-:T]/g, '').slice(0, 14)}Z)`;

// ------------------------------------------------------------------------ SVG paths

const PATH_TOKEN = /([MmLlHhVvCcSsQqTtAaZz])|(-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/g;
const ARGS = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };

/** An arc of an ellipse as curves, the way SVG describes one (from the current point to x, y). */
function arcToCurves(x0, y0, rx, ry, rotation, large, sweep, x, y) {
  if (!rx || !ry || (x0 === x && y0 === y)) return [[x0, y0, x, y, x, y]];
  rx = Math.abs(rx); ry = Math.abs(ry);
  const phi = (rotation * Math.PI) / 180;
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  const dx = (x0 - x) / 2;
  const dy = (y0 - y) / 2;
  const x1 = cos * dx + sin * dy;
  const y1 = -sin * dx + cos * dy;
  const lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
  if (lambda > 1) { rx *= Math.sqrt(lambda); ry *= Math.sqrt(lambda); }
  const sign = large === sweep ? -1 : 1;
  const top = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
  const factor = sign * Math.sqrt(Math.max(0, top) / (rx * rx * y1 * y1 + ry * ry * x1 * x1));
  const cx1 = factor * ((rx * y1) / ry);
  const cy1 = factor * (-(ry * x1) / rx);
  const cx = cos * cx1 - sin * cy1 + (x0 + x) / 2;
  const cy = sin * cx1 + cos * cy1 + (y0 + y) / 2;
  const angle = (ux, uy, vx, vy) => {
    const value = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    return value;
  };
  const start = angle(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry);
  let delta = angle((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry);
  if (!sweep && delta > 0) delta -= 2 * Math.PI;
  if (sweep && delta < 0) delta += 2 * Math.PI;
  const pieces = Math.max(1, Math.ceil(Math.abs(delta) / (Math.PI / 2) - 1e-9));
  const step = delta / pieces;
  const handle = (4 / 3) * Math.tan(step / 4);
  const curves = [];
  for (let i = 0; i < pieces; i++) {
    const a1 = start + i * step;
    const a2 = a1 + step;
    const point = (a, k) => {
      const px = rx * (Math.cos(a) - k * Math.sin(a));
      const py = ry * (Math.sin(a) + k * Math.cos(a));
      return [cos * px - sin * py + cx, sin * px + cos * py + cy];
    };
    const [c1x, c1y] = point(a1, handle);
    const [c2x, c2y] = point(a2, -handle);
    const [ex, ey] = point(a2, 0);
    curves.push([c1x, c1y, c2x, c2y, ex, ey]);
  }
  return curves;
}

/**
 * The path of an SVG "d" attribute as moves, lines and curves in absolute coordinates.
 * @returns {Array<['M'|'L'|'C'|'Z', ...number[]]>}
 */
export function parsePath(d) {
  const out = [];
  const tokens = [...String(d).matchAll(PATH_TOKEN)].map((m) => (m[1] ? m[1] : Number(m[2])));
  let i = 0;
  let command = '';
  let x = 0; let y = 0; let startX = 0; let startY = 0;
  let lastControl = null;   // of the curve before, for the short forms S and T
  let lastKind = '';
  while (i < tokens.length) {
    if (typeof tokens[i] === 'string') command = tokens[i++];
    else if (!command) break;
    const upper = command.toUpperCase();
    const relative = command !== upper;
    const need = ARGS[upper];
    if (need === undefined) break;
    if (upper === 'Z') {
      out.push(['Z']);
      x = startX; y = startY; lastKind = 'Z';
      continue;
    }
    if (i + need > tokens.length || tokens.slice(i, i + need).some((t) => typeof t !== 'number')) break;
    const a = tokens.slice(i, i + need);
    i += need;
    const ox = relative ? x : 0;
    const oy = relative ? y : 0;
    if (upper === 'M') {
      x = a[0] + ox; y = a[1] + oy; startX = x; startY = y;
      out.push(['M', x, y]);
      command = relative ? 'l' : 'L';   // more pairs after a move are lines
    } else if (upper === 'L') { x = a[0] + ox; y = a[1] + oy; out.push(['L', x, y]); }
    else if (upper === 'H') { x = a[0] + ox; out.push(['L', x, y]); }
    else if (upper === 'V') { y = a[0] + oy; out.push(['L', x, y]); }
    else if (upper === 'C') {
      out.push(['C', a[0] + ox, a[1] + oy, a[2] + ox, a[3] + oy, a[4] + ox, a[5] + oy]);
      lastControl = [a[2] + ox, a[3] + oy];
      x = a[4] + ox; y = a[5] + oy;
    } else if (upper === 'S') {
      const c1 = lastKind === 'C' && lastControl ? [2 * x - lastControl[0], 2 * y - lastControl[1]] : [x, y];
      out.push(['C', c1[0], c1[1], a[0] + ox, a[1] + oy, a[2] + ox, a[3] + oy]);
      lastControl = [a[0] + ox, a[1] + oy];
      x = a[2] + ox; y = a[3] + oy;
    } else if (upper === 'Q' || upper === 'T') {
      const control = upper === 'Q' ? [a[0] + ox, a[1] + oy]
        : lastKind === 'Q' && lastControl ? [2 * x - lastControl[0], 2 * y - lastControl[1]] : [x, y];
      const ex = (upper === 'Q' ? a[2] : a[0]) + ox;
      const ey = (upper === 'Q' ? a[3] : a[1]) + oy;
      out.push(['C', x + (2 / 3) * (control[0] - x), y + (2 / 3) * (control[1] - y), ex + (2 / 3) * (control[0] - ex), ey + (2 / 3) * (control[1] - ey), ex, ey]);
      lastControl = control;
      x = ex; y = ey;
    } else if (upper === 'A') {
      const ex = a[5] + ox;
      const ey = a[6] + oy;
      for (const curve of arcToCurves(x, y, a[0], a[1], a[2], a[3] ? 1 : 0, a[4] ? 1 : 0, ex, ey)) out.push(['C', ...curve]);
      x = ex; y = ey;
    }
    lastKind = upper === 'S' ? 'C' : upper === 'T' ? 'Q' : upper;
  }
  return out;
}

// ------------------------------------------------------------------------ a page

export class Page {
  constructor(doc, width, height, index) {
    this.doc = doc;
    this.width = width;
    this.height = height;
    this.index = index;
    this.ops = [];
    this.links = [];
    this.fonts = new Set();
    this.forms = new Set();
    /** Every piece of text drawn on this page, for the checks and the tests. */
    this.text = [];
  }

  #y(y) { return this.height - y; }

  #paint({ fill, stroke, lineWidth = 1, dash, cap, join, evenOdd } = {}) {
    const ops = [];
    if (fill) ops.push(`${rgb(fill)} rg`);
    if (stroke) {
      ops.push(`${rgb(stroke)} RG ${num(lineWidth)} w`);
      if (cap !== undefined) ops.push(`${cap === 'round' ? 1 : cap === 'square' ? 2 : 0} J`);
      if (join !== undefined) ops.push(`${join === 'round' ? 1 : join === 'bevel' ? 2 : 0} j`);
      if (dash) ops.push(`[${dash.map(num).join(' ')}] 0 d`);
    }
    const end = fill && stroke ? (evenOdd ? 'B*' : 'B') : fill ? (evenOdd ? 'f*' : 'f') : stroke ? 'S' : 'n';
    return { before: ops.join(' '), end };
  }

  /** A rectangle, with round corners when `radius` is given. */
  rect(x, y, width, height, style = {}) {
    if (width <= 0 || height <= 0) return this;
    const paint = this.#paint(style);
    const r = Math.min(style.radius || 0, width / 2, height / 2);
    let shape;
    if (!r) shape = `${num(x)} ${num(this.#y(y + height))} ${num(width)} ${num(height)} re`;
    else {
      const k = r * 0.5523;
      const x1 = x + width;
      const y1 = y + height;
      const P = (px, py) => `${num(px)} ${num(this.#y(py))}`;
      shape = [
        `${P(x + r, y)} m`, `${P(x1 - r, y)} l`, `${P(x1 - r + k, y)} ${P(x1, y + r - k)} ${P(x1, y + r)} c`,
        `${P(x1, y1 - r)} l`, `${P(x1, y1 - r + k)} ${P(x1 - r + k, y1)} ${P(x1 - r, y1)} c`,
        `${P(x + r, y1)} l`, `${P(x + r - k, y1)} ${P(x, y1 - r + k)} ${P(x, y1 - r)} c`,
        `${P(x, y + r)} l`, `${P(x, y + r - k)} ${P(x + r - k, y)} ${P(x + r, y)} c`, 'h',
      ].join(' ');
    }
    this.ops.push(`q ${paint.before} ${shape} ${paint.end} Q`);
    return this;
  }

  line(x1, y1, x2, y2, style = {}) {
    const paint = this.#paint({ stroke: style.color || '#000000', lineWidth: style.width ?? 1, dash: style.dash, cap: style.cap });
    this.ops.push(`q ${paint.before} ${num(x1)} ${num(this.#y(y1))} m ${num(x2)} ${num(this.#y(y2))} l S Q`);
    return this;
  }

  circle(cx, cy, r, style = {}) {
    const k = r * 0.5523;
    const P = (px, py) => `${num(px)} ${num(this.#y(py))}`;
    const paint = this.#paint(style);
    const shape = [
      `${P(cx + r, cy)} m`,
      `${P(cx + r, cy + k)} ${P(cx + k, cy + r)} ${P(cx, cy + r)} c`,
      `${P(cx - k, cy + r)} ${P(cx - r, cy + k)} ${P(cx - r, cy)} c`,
      `${P(cx - r, cy - k)} ${P(cx - k, cy - r)} ${P(cx, cy - r)} c`,
      `${P(cx + k, cy - r)} ${P(cx + r, cy - k)} ${P(cx + r, cy)} c`, 'h',
    ].join(' ');
    this.ops.push(`q ${paint.before} ${shape} ${paint.end} Q`);
    return this;
  }

  /**
   * A drawing given as SVG path data. `x`, `y` is where the path's own origin lands and `scale`
   * how many points one unit of the path is. `flip` is for outlines of letters, whose y runs up.
   */
  path(d, style = {}) {
    const segments = typeof d === 'string' ? parsePath(d) : d;
    const { x = 0, y = 0, scale = 1, flip = false } = style;
    const P = (px, py) => `${num(x + px * scale)} ${num(this.#y(y + (flip ? -py : py) * scale))}`;
    const paint = this.#paint(style);
    const shape = segments.map((s) => (s[0] === 'M' ? `${P(s[1], s[2])} m`
      : s[0] === 'L' ? `${P(s[1], s[2])} l`
        : s[0] === 'C' ? `${P(s[1], s[2])} ${P(s[3], s[4])} ${P(s[5], s[6])} c` : 'h')).join(' ');
    this.ops.push(`q ${paint.before} ${shape} ${paint.end} Q`);
    return this;
  }

  /** Everything drawn by `draw` shows only inside the rectangle. */
  clip(x, y, width, height, draw) {
    this.ops.push(`q ${num(x)} ${num(this.#y(y + height))} ${num(width)} ${num(height)} re W n`);
    draw();
    this.ops.push('Q');
    return this;
  }

  /**
   * One run of glyphs of one font on a baseline.
   * @param {number} x left edge
   * @param {number} baseline y of the baseline
   * @param {object} face a font registered with doc.face()
   * @param {number} size in points
   * @param {string} colour
   * @param {number[]} glyphs
   * @param {number[]} [kerns] kerns[i] moves the glyph after i, in units of the font
   * @param {number} [tracking] extra space after every glyph, in points
   */
  glyphs(x, baseline, face, size, colour, glyphs, kerns, tracking = 0) {
    if (!glyphs.length) return this;
    this.fonts.add(face);
    const scale = 1000 / face.font.unitsPerEm;
    let array = '';
    let open = '';
    for (let i = 0; i < glyphs.length; i++) {
      face.used.add(glyphs[i]);
      open += hex4(glyphs[i]);
      const kern = kerns ? kerns[i] || 0 : 0;
      if (kern && i < glyphs.length - 1) {
        array += `<${open}>${num(-kern * scale)}`;
        open = '';
      }
    }
    if (open) array += `<${open}>`;
    this.ops.push(`BT /${face.id} ${num(size)} Tf ${rgb(colour)} rg ${num(tracking)} Tc 1 0 0 1 ${num(x)} ${num(this.#y(baseline))} Tm [${array}] TJ ET`);
    return this;
  }

  /** Shows a drawing made once with doc.form(), its top left corner at x, y. */
  place(form, x, y) {
    this.forms.add(form);
    this.ops.push(`q 1 0 0 1 ${num(x)} ${num(this.#y(y + form.page.height))} cm /${form.id} Do Q`);
    return this;
  }

  /** A place to click: `target` is { url } or { anchor }, an anchor being a name given with doc.anchor(). */
  link(x, y, width, height, target) {
    this.links.push({ x, y, width, height, target });
    return this;
  }
}

// ------------------------------------------------------------------------ the document

export class PdfDoc {
  /**
   * @param {object} info
   * @param {string} info.title shown as the name of the window
   * @param {string} [info.author]
   * @param {string} [info.subject]
   * @param {string} [info.lang] language code for screen readers
   * @param {Date} [info.date] the same date and the same content give the same file, byte for byte
   */
  constructor(info = {}) {
    this.info = { title: '', author: '', subject: '', lang: 'en', date: new Date(0), ...info };
    this.pages = [];
    this.faces = [];
    this.forms = [];
    this.anchors = new Map();
    this.outline = [];
  }

  addPage(width = 595.28, height = 841.89) {
    const page = new Page(this, width, height, this.pages.length);
    this.pages.push(page);
    return page;
  }

  /**
   * A drawing that is stored once and shown on as many pages as wanted (Page.place): the logo of
   * the running head, for one. `paint` gets a page of the given size to draw on.
   */
  form(width, height, paint) {
    const page = new Page(this, width, height, -1);
    paint(page);
    const form = { id: `X${this.forms.length + 1}`, page };
    this.forms.push(form);
    return form;
  }

  /** Registers a font. The returned face is what Page.glyphs() takes. */
  face(font) {
    let face = this.faces.find((item) => item.font === font);
    if (!face) {
      face = { id: `F${this.faces.length + 1}`, font, used: new Set(), unicode: new Map() };
      this.faces.push(face);
    }
    return face;
  }

  /** Names a place: links and bookmarks point at it. */
  anchor(name, page, y = 0) {
    if (!this.anchors.has(name)) this.anchors.set(name, { page: page.index, y });
  }

  /** A bookmark in the reader's side panel. `level` 0 is the top. */
  bookmark(title, anchor, level = 0) {
    this.outline.push({ title, anchor, level });
  }

  build() {
    const chunks = [];
    let length = 0;
    const offsets = [0];
    const push = (data) => {
      const bytes = typeof data === 'string' ? Buffer.from(data, 'latin1') : data;
      chunks.push(bytes);
      length += bytes.length;
    };
    let last = 0;
    const reserve = () => { last += 1; return last; };
    const pending = new Map();
    const put = (id, dict, stream) => pending.set(id, { dict, stream });
    const add = (dict, stream) => { const id = reserve(); put(id, dict, stream); return id; };
    const packed = (bytes) => zlib.deflateSync(bytes, { level: 9 });

    const catalog = reserve();
    const tree = reserve();
    const pageIds = this.pages.map(() => reserve());

    // fonts: only faces that drew something
    const fontIds = new Map();
    for (const face of this.faces) {
      if (!face.used.size) continue;
      const font = face.font;
      const used = [...face.used].sort((a, b) => a - b);
      const file = font.subset(used);
      const tag = [...createHash('sha256').update(font.postName).update(used.join(',')).digest()].slice(0, 6)
        .map((byte) => String.fromCharCode(65 + (byte % 26))).join('');
      const name = `${tag}+${font.postName}`;
      const scale = 1000 / font.unitsPerEm;
      const fileData = packed(file);
      const fileId = add(`<< /Length ${fileData.length} /Length1 ${file.length} /Filter /FlateDecode >>`, fileData);
      const flags = 4 | (font.italicAngle ? 64 : 0);   // "symbolic": the glyphs are addressed by number
      const descriptor = add(
        `<< /Type /FontDescriptor /FontName /${name} /Flags ${flags} /FontBBox [${font.bbox.map((v) => num(v * scale)).join(' ')}]`
        + ` /ItalicAngle ${num(font.italicAngle)} /Ascent ${num(font.ascent * scale)} /Descent ${num(font.descent * scale)}`
        + ` /CapHeight ${num(font.capHeight * scale)} /XHeight ${num(font.xHeight * scale)} /StemV ${font.weight >= 600 ? 120 : 80} /FontFile2 ${fileId} 0 R >>`,
      );
      // widths, in runs of glyphs that follow each other
      let widths = '';
      for (let i = 0; i < used.length;) {
        let j = i;
        while (j + 1 < used.length && used[j + 1] === used[j] + 1) j += 1;
        widths += `${used[i]} [${used.slice(i, j + 1).map((glyph) => num(font.advance(glyph) * scale)).join(' ')}] `;
        i = j + 1;
      }
      const cid = add(
        `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${name} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >>`
        + ` /FontDescriptor ${descriptor} 0 R /DW 0 /W [${widths.trim()}] /CIDToGIDMap /Identity >>`,
      );
      // the way back from glyph to character, for select, search and copy
      const pairs = used.filter((glyph) => face.unicode.has(glyph)).map((glyph) => {
        const text = face.unicode.get(glyph);
        let code = '';
        for (let i = 0; i < text.length; i++) code += hex4(text.charCodeAt(i));
        return `<${hex4(glyph)}> <${code}>`;
      });
      let map = '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n'
        + '/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n';
      for (let i = 0; i < pairs.length; i += 100) {
        const block = pairs.slice(i, i + 100);
        map += `${block.length} beginbfchar\n${block.join('\n')}\nendbfchar\n`;
      }
      map += 'endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n';
      const mapData = packed(Buffer.from(map, 'latin1'));
      const toUnicode = add(`<< /Length ${mapData.length} /Filter /FlateDecode >>`, mapData);
      fontIds.set(face, add(`<< /Type /Font /Subtype /Type0 /BaseFont /${name} /Encoding /Identity-H /DescendantFonts [${cid} 0 R] /ToUnicode ${toUnicode} 0 R >>`));
    }

    const destination = (anchor) => {
      const place = this.anchors.get(anchor);
      if (!place) return null;
      const page = this.pages[place.page];
      return `[${pageIds[place.page]} 0 R /XYZ 0 ${num(page.height - Math.max(0, place.y - 12))} null]`;
    };

    const fontsOf = (page) => [...page.fonts].filter((face) => fontIds.has(face)).map((face) => `/${face.id} ${fontIds.get(face)} 0 R`).join(' ');

    // drawings that are stored once
    const formIds = new Map();
    for (const form of this.forms) {
      const content = packed(Buffer.from(form.page.ops.join('\n'), 'latin1'));
      formIds.set(form, add(
        `<< /Type /XObject /Subtype /Form /BBox [0 0 ${num(form.page.width)} ${num(form.page.height)}] /Resources << /Font << ${fontsOf(form.page)} >> >>`
        + ` /Length ${content.length} /Filter /FlateDecode >>`, content,
      ));
    }

    // pages
    this.pages.forEach((page, index) => {
      const content = packed(Buffer.from(page.ops.join('\n'), 'latin1'));
      const contentId = add(`<< /Length ${content.length} /Filter /FlateDecode >>`, content);
      const annots = [];
      for (const link of page.links) {
        const rect = `[${num(link.x)} ${num(page.height - link.y - link.height)} ${num(link.x + link.width)} ${num(page.height - link.y)}]`;
        // Only a place in this document: the writer has no way to write an address, an action or a script.
        const dest = destination(link.target.anchor);
        if (dest) annots.push(add(`<< /Type /Annot /Subtype /Link /Rect ${rect} /Border [0 0 0] /Dest ${dest} >>`));
      }
      const forms = [...page.forms].map((form) => `/${form.id} ${formIds.get(form)} 0 R`).join(' ');
      put(pageIds[index],
        `<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 ${num(page.width)} ${num(page.height)}] /Resources << /Font << ${fontsOf(page)} >>${forms ? ` /XObject << ${forms} >>` : ''} >>`
        + ` /Contents ${contentId} 0 R${annots.length ? ` /Annots [${annots.map((id) => `${id} 0 R`).join(' ')}]` : ''} >>`);
    });
    put(tree, `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${this.pages.length} >>`);

    // bookmarks: a tree made from the levels
    let outlineRoot = 0;
    const marks = this.outline.filter((item) => this.anchors.has(item.anchor));
    if (marks.length) {
      outlineRoot = reserve();
      const nodes = marks.map((item) => ({ ...item, id: reserve(), children: [], parent: null }));
      const top = [];
      const stack = [];
      for (const node of nodes) {
        while (stack.length && stack[stack.length - 1].level >= node.level) stack.pop();
        node.parent = stack.length ? stack[stack.length - 1] : null;
        (node.parent ? node.parent.children : top).push(node);
        stack.push(node);
      }
      const write = (list, parentId) => list.forEach((node, index) => {
        const all = (n) => n.children.reduce((sum, child) => sum + 1 + all(child), 0);
        let dict = `<< /Title ${pdfText(node.title)} /Parent ${parentId} 0 R /Dest ${destination(node.anchor)}`;
        if (index > 0) dict += ` /Prev ${list[index - 1].id} 0 R`;
        if (index < list.length - 1) dict += ` /Next ${list[index + 1].id} 0 R`;
        // a negative count: the reader shows the branch closed
        if (node.children.length) dict += ` /First ${node.children[0].id} 0 R /Last ${node.children[node.children.length - 1].id} 0 R /Count ${-all(node)}`;
        put(node.id, `${dict} >>`);
        write(node.children, node.id);
      });
      write(top, outlineRoot);
      put(outlineRoot, `<< /Type /Outlines /First ${top[0].id} 0 R /Last ${top[top.length - 1].id} 0 R /Count ${top.length} >>`);
    }

    const info = add(
      `<< /Title ${pdfText(this.info.title)}${this.info.author ? ` /Author ${pdfText(this.info.author)}` : ''}`
      + `${this.info.subject ? ` /Subject ${pdfText(this.info.subject)}` : ''} /Creator ${pdfText(this.info.author || 'hackmywebsite.ai')}`
      + ` /Producer (hackmywebsite.ai report kit) /CreationDate ${pdfDate(this.info.date)} /ModDate ${pdfDate(this.info.date)} >>`,
    );
    put(catalog,
      `<< /Type /Catalog /Pages ${tree} 0 R /Lang ${pdfText(this.info.lang)} /ViewerPreferences << /DisplayDocTitle true >>`
      + `${outlineRoot ? ` /Outlines ${outlineRoot} 0 R` : ''} >>`);

    // the file
    push('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n');
    const digest = createHash('sha256');
    for (let id = 1; id <= last; id++) {
      const object = pending.get(id);
      offsets[id] = length;
      push(`${id} 0 obj\n${object.dict}\n`);
      digest.update(object.dict);
      if (object.stream) {
        push('stream\n');
        push(object.stream);
        push('\nendstream\n');
        digest.update(object.stream);
      }
      push('endobj\n');
    }
    const xref = length;
    let table = `xref\n0 ${last + 1}\n0000000000 65535 f \n`;
    for (let id = 1; id <= last; id++) table += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
    const fileId = digest.digest('hex').slice(0, 32).toUpperCase();
    push(`${table}trailer\n<< /Size ${last + 1} /Root ${catalog} 0 R /Info ${info} 0 R /ID [<${fileId}> <${fileId}>] >>\nstartxref\n${xref}\n%%EOF\n`);
    return new Uint8Array(Buffer.concat(chunks, length));
  }
}
