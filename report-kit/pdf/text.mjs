// text.mjs - sets text: which font shows a character, how wide a word is, where a line ends.
//
// A style is { family, size, color, tracking, upper }: `family` names a list of fonts (the first
// that has the character shows it), `tracking` is extra space after every letter in parts of the
// size, `upper` sets capitals. A paragraph is a list of spans { text, style, link, mark }.
//
// Lines are filled one after the other and end ragged: no hyphens, no stretched spaces. A word
// that is wider than its line (an address, a hash) is cut where an address may be cut, and letter
// by letter when even that does not fit.

/** Characters the fonts may lack, and what stands in for them. */
const STAND_INS = new Map(Object.entries({
  '\u2192': '->', '\u2190': '<-', '\u2194': '<->', '\u21d2': '=>', '\u2265': '>=', '\u2264': '<=', '\u2260': '!=', '\u2248': '~',
  '\u2018': "'", '\u2019': "'", '\u201a': ',', '\u201c': '"', '\u201d': '"', '\u201e': '"', '\u2032': "'", '\u2033': '"',
  '\u2010': '-', '\u2011': '-', '\u2012': '-', '\u2013': '-', '\u2014': '-', '\u2015': '-', '\u2212': '-',
  '\u2026': '...', '\u2022': '\u00b7', '\u25cf': '\u00b7', '\u25a0': '\u00b7', '\u2713': 'v', '\u2714': 'v', '\u2717': 'x', '\u2718': 'x',
  '\u00a0': ' ', '\u2002': ' ', '\u2003': ' ', '\u2009': ' ', '\u200a': ' ', '\u202f': ' ', '\u3000': ' ',
  '\ufb01': 'fi', '\ufb02': 'fl',
}));
/** What a reader gets when copying a character the document shows as a box. */
const UNKNOWN = '\ufffd';

/** After these an address or a long technical word may go on at the next line. */
const SOFT_BREAK = /[/\\?&=_.,:;%@#+|~-]/;
const SPACE = /[ \t\r\f\v]/;
// characters that show nothing: the ones that only steer a browser, and control codes in evidence
const IGNORED = /[\u0000-\u0008\u000e-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060\ufeff]/g;

export class Type {
  /**
   * @param {import('./writer.mjs').PdfDoc} doc
   * @param {Record<string, import('./font.mjs').Font[]>} families
   * @param {string} lang the language of the document, for capitals
   */
  constructor(doc, families, lang = 'en') {
    this.doc = doc;
    this.lang = lang;
    this.families = {};
    for (const [name, fonts] of Object.entries(families)) this.families[name] = fonts.map((font) => doc.face(font));
    /** Characters no font could show. */
    this.missing = new Map();
    this.cache = new Map();
  }

  // --------------------------------------------------------------------- shaping

  /** The face and glyph of one character in a family, or null. */
  #find(family, char) {
    const faces = this.families[family] || this.families.body;
    const code = char.codePointAt(0);
    for (const face of faces) {
      const glyph = face.font.glyphFor(code);
      if (glyph) return { face, glyph };
    }
    return null;
  }

  /**
   * A text in one style as pieces of one font each.
   * @returns {{ pieces: Array<{ face: object, glyphs: number[], kerns: number[], units: number }>, width: number }}
   */
  shape(text, style) {
    const key = `${style.family}|${style.size}|${style.tracking || 0}|${text}`;
    const known = this.cache.get(key);
    if (known) return known;
    const pieces = [];
    let piece = null;
    let count = 0;
    const put = (face, glyph, source) => {
      if (!piece || piece.face !== face) {
        piece = { face, glyphs: [], kerns: [], units: 0 };
        pieces.push(piece);
      } else {
        const kern = face.font.kern(piece.glyphs[piece.glyphs.length - 1], glyph);
        piece.kerns[piece.glyphs.length - 1] = kern;
        piece.units += kern;
      }
      piece.glyphs.push(glyph);
      piece.kerns.push(0);
      piece.units += face.font.advance(glyph);
      if (source && !face.unicode.has(glyph)) face.unicode.set(glyph, source);
      count += 1;
    };
    const place = (char, depth = 0) => {
      const hit = this.#find(style.family, char);
      if (hit) { put(hit.face, hit.glyph, char); return; }
      if (depth < 2) {
        const stand = STAND_INS.get(char);
        if (stand !== undefined) { for (const ch of stand) place(ch, depth + 1); return; }
        // an accented letter the fonts lack keeps its letter
        const bare = char.normalize('NFKD').replace(/\p{M}+/gu, '');
        if (bare && bare !== char) { for (const ch of bare) place(ch, depth + 1); return; }
        // a family without it borrows from the text face: better another letter shape than none
        if (style.family !== 'body') {
          const borrowed = this.#find('body', char);
          if (borrowed) { put(borrowed.face, borrowed.glyph, char); return; }
        }
      }
      if (/\s/u.test(char)) { const space = this.#find(style.family, ' '); if (space) put(space.face, space.glyph, ' '); return; }
      // No letter for it: the box every font has for that (its glyph 0). A question mark would
      // read as part of an address. A box that the text itself brought along is not ours to count.
      if (char !== UNKNOWN) this.missing.set(char, (this.missing.get(char) || 0) + 1);
      put((this.families[style.family] || this.families.body)[0], 0, UNKNOWN);
    };
    for (const char of text) place(char);
    let width = 0;
    for (const item of pieces) width += (item.units / item.face.font.unitsPerEm) * style.size;
    width += count * (style.tracking || 0) * style.size;
    const result = { pieces, width };
    if (this.cache.size > 60000) this.cache.clear();
    this.cache.set(key, result);
    return result;
  }

  /** True when the fonts lack a character of this text, so the document shows a box in its place. */
  lacks(text, style) {
    const shows = (char, depth) => {
      if (char === UNKNOWN || /\s/u.test(char) || this.#find(style.family, char)) return true;
      if (depth >= 2) return false;
      const stand = STAND_INS.get(char);
      if (stand !== undefined) return [...stand].every((ch) => shows(ch, depth + 1));
      const bare = char.normalize('NFKD').replace(/\p{M}+/gu, '');
      if (bare && bare !== char) return [...bare].every((ch) => shows(ch, depth + 1));
      return style.family !== 'body' && Boolean(this.#find('body', char));
    };
    for (const char of this.cased(text, style)) if (!shows(char, 0)) return true;
    return false;
  }

  /** The text as the style shows it: capitals where the style asks for them. */
  cased(text, style) {
    const clean = String(text ?? '').replace(IGNORED, '');
    return style.upper ? clean.toLocaleUpperCase(this.lang) : clean;
  }

  /** The width of a text on one line, in points. */
  width(text, style) {
    const shaped = this.shape(this.cased(text, style), style);
    // the space after the last letter is not part of what is seen
    return shaped.width - (text ? (style.tracking || 0) * style.size : 0);
  }

  /** Where the baseline sits in a line of this height, from the top of the line. */
  baseline(style, lineHeight) {
    const font = (this.families[style.family] || this.families.body)[0].font;
    const ascent = (font.ascent / font.unitsPerEm) * style.size;
    const descent = (-font.descent / font.unitsPerEm) * style.size;
    return (lineHeight - (ascent + descent)) / 2 + ascent;
  }

  /** How high the capitals of a style are, in points. */
  capHeight(style) {
    const font = (this.families[style.family] || this.families.body)[0].font;
    return (font.capHeight / font.unitsPerEm) * style.size;
  }

  // ----------------------------------------------------------------------- lines

  /** A text as words, spaces and the places inside a long word where a line may end. */
  #items(spans) {
    const items = [];
    for (const span of spans) {
      const style = span.style;
      const text = this.cased(span.text, style);
      if (!text) continue;
      const extra = { link: span.link || null, mark: span.mark || null };
      for (const part of text.split(/(\n|[ \t\r\f\v]+)/)) {
        if (!part) continue;
        if (part === '\n') { items.push({ kind: 'newline' }); continue; }
        if (SPACE.test(part[0])) {
          items.push({ kind: 'space', style, width: this.shape(' ', style).width, text: ' ', ...extra });
          continue;
        }
        // a long word, or one that looks like an address, may be cut after a slash, a dot or a dash
        const chars = [...part];
        const technical = chars.length > 22 || /[/\\=&]|\.\w/.test(part) || style.family === 'mono';
        if (!technical) { items.push({ kind: 'word', style, text: part, width: this.shape(part, style).width, ...extra }); continue; }
        let chunk = '';
        chars.forEach((char, index) => {
          chunk += char;
          const last = index === chars.length - 1;
          if (last || (SOFT_BREAK.test(char) && chunk.length >= 2 && !SOFT_BREAK.test(chars[index + 1]))) {
            items.push({ kind: 'word', style, text: chunk, width: this.shape(chunk, style).width, ...extra });
            if (!last) items.push({ kind: 'break' });
            chunk = '';
          }
        });
      }
    }
    return items;
  }

  /** A word that is wider than a whole line, cut into pieces that fit. */
  #cut(item, width) {
    const out = [];
    let chunk = '';
    for (const char of item.text) {
      if (chunk && this.shape(chunk + char, item.style).width > width) {
        out.push({ ...item, text: chunk, width: this.shape(chunk, item.style).width });
        chunk = '';
      }
      chunk += char;
    }
    if (chunk) out.push({ ...item, text: chunk, width: this.shape(chunk, item.style).width });
    return out;
  }

  /**
   * Spans as lines that fit a width.
   * @param {Array<{ text: string, style: object, link?: object, mark?: object }>} spans
   * @param {number} width
   * @param {{ maxLines?: number, align?: 'left'|'center'|'right', more?: string }} [options]
   *   With `maxLines` the text stops there and ends in `more` (three dots when not given).
   */
  lines(spans, width, options = {}) {
    const items = this.#items(spans);
    const lines = [];
    let line = [];
    let used = 0;
    let breakAt = -1;       // index in `line` where it may end
    let lastStyle = spans[0]?.style;
    const close = (items_, hard) => {
      while (items_.length && items_[items_.length - 1].kind !== 'word') items_.pop();
      lines.push({ items: items_, hard });
    };
    const widthOf = (list) => list.reduce((sum, item) => sum + (item.width || 0), 0);
    const add = (item) => {
      if (used + item.width > width + 0.01 && line.some((entry) => entry.kind === 'word')) {
        if (breakAt >= 0) {
          const rest = line.slice(breakAt).filter((entry, index) => !(index === 0 && entry.kind !== 'word'));
          while (rest.length && rest[0].kind !== 'word') rest.shift();
          close(line.slice(0, breakAt), false);
          line = rest;
        } else {
          close(line, false);
          line = [];
        }
        used = widthOf(line);
        breakAt = -1;
      }
      line.push(item);
      used += item.width;
    };
    for (const item of items) {
      if (item.style) lastStyle = item.style;
      if (item.kind === 'newline') {
        close(line, true);
        line = []; used = 0; breakAt = -1;
      } else if (item.kind === 'space') {
        if (!line.length) continue;
        breakAt = line.length;
        line.push(item);
        used += item.width;
      } else if (item.kind === 'break') {
        if (line.length) { breakAt = line.length; line.push({ kind: 'break', width: 0 }); }
      } else if (item.width > width) {
        for (const piece of this.#cut(item, width)) { add(piece); breakAt = line.length; }
      } else add(item);
    }
    if (line.some((entry) => entry.kind === 'word') || !lines.length) close(line, true);

    let kept = lines;
    if (options.maxLines && lines.length > options.maxLines) {
      kept = lines.slice(0, options.maxLines);
      const last = kept[kept.length - 1];
      const style = [...last.items].reverse().find((entry) => entry.style)?.style || lastStyle;
      const more = { kind: 'word', style, text: options.more ?? '...', width: this.shape(options.more ?? '...', style).width };
      while (last.items.length && widthOf(last.items) + more.width > width) last.items.pop();
      while (last.items.length && last.items[last.items.length - 1].kind !== 'word') last.items.pop();
      last.items.push(more);
      last.cut = true;
    }
    return kept.map((entry) => this.#finish(entry.items, width, options.align || 'left'));
  }

  /** The items of one line as runs of one font, colour and size, each with its place. */
  #finish(items, width, align) {
    const runs = [];
    let x = 0;
    let text = '';
    for (const item of items) {
      if (item.kind === 'break') continue;
      text += item.text;
      const shaped = this.shape(item.text, item.style);
      let at = x;
      for (const piece of shaped.pieces) {
        const size = item.style.size;
        const tracking = (item.style.tracking || 0) * size;
        const pieceWidth = (piece.units / piece.face.font.unitsPerEm) * size + piece.glyphs.length * tracking;
        const previous = runs[runs.length - 1];
        const joins = previous && previous.face === piece.face && previous.style === item.style && previous.link === item.link && previous.mark === item.mark
          && Math.abs(previous.x + previous.width - at) < 0.01;
        if (joins) {
          previous.glyphs.push(...piece.glyphs);
          previous.kerns.push(...piece.kerns);
          previous.width += pieceWidth;
        } else {
          runs.push({ face: piece.face, style: item.style, glyphs: [...piece.glyphs], kerns: [...piece.kerns], x: at, width: pieceWidth, link: item.link, mark: item.mark });
        }
        at += pieceWidth;
      }
      x += item.width;
    }
    // the tracking after the last letter is no part of the line
    const lastStyle = [...items].reverse().find((item) => item.style)?.style;
    const seen = x - (lastStyle ? (lastStyle.tracking || 0) * lastStyle.size : 0);
    const shift = align === 'center' ? (width - seen) / 2 : align === 'right' ? width - seen : 0;
    if (shift) for (const run of runs) run.x += shift;
    return { runs, width: seen, text, offset: shift };
  }

  /**
   * Lines of about the same length: for a title, where a single word on the last line looks lost.
   * The number of lines stays what it would be anyway.
   */
  balanced(spans, width, options = {}) {
    const first = this.lines(spans, width, options);
    if (first.length < 2 || options.maxLines) return first;
    let low = Math.max(...first.map((line) => line.width)) / 2;
    let high = width;
    let best = first;
    let bestWidth = width;
    for (let i = 0; i < 12; i++) {
      const mid = (low + high) / 2;
      const attempt = this.lines(spans, mid, options);
      if (attempt.length <= first.length && Math.max(...attempt.map((line) => line.width)) <= mid + 0.01) { best = attempt; bestWidth = mid; high = mid; }
      else low = mid;
    }
    // lines set in a narrower box stand in the middle or at the right of the real one
    const shift = options.align === 'center' ? (width - bestWidth) / 2 : options.align === 'right' ? width - bestWidth : 0;
    if (shift) for (const line of best) for (const run of line.runs) run.x += shift;
    return best;
  }

  /** One line that must fit: a text that is too long loses its end and gets three dots. */
  fit(text, style, width) {
    return this.lines([{ text, style }], width, { maxLines: 1 })[0];
  }

  /** Draws a line made by lines(): `x` is the left edge of its box, `baseline` the y of its baseline. */
  draw(page, line, x, baseline) {
    for (const run of line.runs) {
      const { style } = run;
      const size = style.size;
      if (run.mark) {
        const pad = run.mark.pad ?? 1.5;
        const height = run.mark.height ?? size * 1.32;
        page.rect(x + run.x - pad, baseline - height * 0.76, run.width + pad * 2, height, { fill: run.mark.fill, radius: run.mark.radius ?? 2 });
      }
      page.glyphs(x + run.x, baseline, run.face, size, style.color || '#000000', run.glyphs, run.kerns, (style.tracking || 0) * size);
      if (style.under) page.line(x + run.x, baseline + size * 0.17, x + run.x + run.width, baseline + size * 0.17, { color: style.under, width: Math.max(0.4, size * 0.055) });
      if (run.link) page.link(x + run.x, baseline - size * 0.9, run.width, size * 1.25, run.link);
    }
    if (line.text) page.text.push(line.text);
  }
}
