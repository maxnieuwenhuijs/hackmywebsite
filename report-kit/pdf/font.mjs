// font.mjs - reads a TrueType font for the PDF maker: which glyph a character is, how wide it is,
// how two glyphs sit together (kerning), and a smaller copy of the font with only the glyphs a
// document uses.
//
// It reads plain TrueType with "glyf" outlines, the form report-kit/fonts/pdf holds (see
// make-pdf-fonts.py there). No variable fonts, no CFF, no WOFF: a PDF cannot hold those either.
// Works on a Uint8Array and imports nothing, so it runs wherever JavaScript runs.

export class FontError extends Error {
  constructor(message) { super(`font: ${message}`); this.name = 'FontError'; }
}

const tagOf = (view, at) => String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3));

export class Font {
  /**
   * @param {Uint8Array} bytes the font file
   * @param {string} name how the document calls this font ("inter-400")
   */
  constructor(bytes, name = 'font') {
    this.name = name;
    this.bytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const view = new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength);
    this.view = view;
    if (this.bytes.length < 12) throw new FontError(`${name} is not a font file`);
    const version = view.getUint32(0);
    if (version !== 0x00010000 && version !== 0x74727565) throw new FontError(`${name} is not a TrueType font`);

    this.tables = new Map();
    const count = view.getUint16(4);
    for (let i = 0; i < count; i++) {
      const at = 12 + i * 16;
      this.tables.set(tagOf(view, at), { offset: view.getUint32(at + 8), length: view.getUint32(at + 12) });
    }
    for (const tag of ['head', 'hhea', 'maxp', 'hmtx', 'cmap', 'loca', 'glyf']) {
      if (!this.tables.has(tag)) throw new FontError(`${name} has no "${tag}" table`);
    }

    const head = this.tables.get('head').offset;
    this.unitsPerEm = view.getUint16(head + 18);
    this.bbox = [view.getInt16(head + 36), view.getInt16(head + 38), view.getInt16(head + 40), view.getInt16(head + 42)];
    this.longLoca = view.getInt16(head + 50) === 1;

    const hhea = this.tables.get('hhea').offset;
    this.ascent = view.getInt16(hhea + 4);
    this.descent = view.getInt16(hhea + 6);
    this.numberOfHMetrics = view.getUint16(hhea + 34);

    this.numGlyphs = view.getUint16(this.tables.get('maxp').offset + 4);

    // the heights a designer set for the letters themselves; a font without them gets sound guesses
    this.capHeight = Math.round(this.ascent * 0.72);
    this.xHeight = Math.round(this.ascent * 0.52);
    this.weight = 400;
    const os2 = this.tables.get('OS/2');
    if (os2 && os2.length >= 78) {
      this.weight = view.getUint16(os2.offset + 4);
      const typoAscender = view.getInt16(os2.offset + 68);
      const typoDescender = view.getInt16(os2.offset + 70);
      if (typoAscender > 0 && typoDescender < 0) { this.ascent = typoAscender; this.descent = typoDescender; }
      if (view.getUint16(os2.offset) >= 2 && os2.length >= 90) {
        this.xHeight = view.getInt16(os2.offset + 86) || this.xHeight;
        this.capHeight = view.getInt16(os2.offset + 88) || this.capHeight;
      }
    }
    this.italicAngle = 0;
    const post = this.tables.get('post');
    if (post && post.length >= 8) this.italicAngle = view.getInt32(post.offset + 4) / 65536;

    this.postName = this.#readPostName() || name.replace(/[^A-Za-z0-9-]/g, '');
    this.#readCmap();
    this.#readKerning();
    this.kernCache = new Map();
  }

  #readPostName() {
    const table = this.tables.get('name');
    if (!table) return '';
    const view = this.view;
    const count = view.getUint16(table.offset + 2);
    const strings = table.offset + view.getUint16(table.offset + 4);
    for (let i = 0; i < count; i++) {
      const at = table.offset + 6 + i * 12;
      if (view.getUint16(at + 6) !== 6) continue;
      const platform = view.getUint16(at);
      const length = view.getUint16(at + 8);
      const from = strings + view.getUint16(at + 10);
      let text = '';
      if (platform === 3 || platform === 0) {
        for (let k = 0; k + 1 < length; k += 2) text += String.fromCharCode(view.getUint16(from + k));
      } else {
        for (let k = 0; k < length; k++) text += String.fromCharCode(view.getUint8(from + k));
      }
      text = text.replace(/[^A-Za-z0-9-]/g, '');
      if (text) return text;
    }
    return '';
  }

  // ------------------------------------------------------------------ characters

  #readCmap() {
    const view = this.view;
    const cmap = this.tables.get('cmap').offset;
    const count = view.getUint16(cmap + 2);
    let best = null;
    for (let i = 0; i < count; i++) {
      const at = cmap + 4 + i * 8;
      const platform = view.getUint16(at);
      const encoding = view.getUint16(at + 2);
      const offset = cmap + view.getUint32(at + 4);
      const format = view.getUint16(offset);
      // the full Unicode table beats the 16 bit one
      const rank = format === 12 && (platform === 3 && encoding === 10 || platform === 0) ? 3
        : format === 4 && (platform === 3 && encoding === 1 || platform === 0) ? 2
          : 0;
      if (rank && (!best || rank > best.rank)) best = { rank, offset, format };
    }
    if (!best) throw new FontError(`${this.name} has no Unicode character map`);
    this.cmapFormat = best.format;
    this.cmapOffset = best.offset;
    this.glyphCache = new Map();
  }

  /** The glyph of a character, or 0 when the font does not have it. */
  glyphFor(codePoint) {
    const known = this.glyphCache.get(codePoint);
    if (known !== undefined) return known;
    const view = this.view;
    const at = this.cmapOffset;
    let glyph = 0;
    if (this.cmapFormat === 12) {
      let low = 0;
      let high = view.getUint32(at + 12) - 1;
      while (low <= high) {
        const mid = (low + high) >> 1;
        const group = at + 16 + mid * 12;
        const start = view.getUint32(group);
        if (codePoint < start) high = mid - 1;
        else if (codePoint > view.getUint32(group + 4)) low = mid + 1;
        else { glyph = view.getUint32(group + 8) + (codePoint - start); break; }
      }
    } else if (codePoint <= 0xffff) {
      const segments = view.getUint16(at + 6) >> 1;
      const ends = at + 14;
      const starts = ends + segments * 2 + 2;
      const deltas = starts + segments * 2;
      const ranges = deltas + segments * 2;
      let low = 0;
      let high = segments - 1;
      while (low <= high) {
        const mid = (low + high) >> 1;
        if (codePoint > view.getUint16(ends + mid * 2)) low = mid + 1;
        else if (codePoint < view.getUint16(starts + mid * 2)) high = mid - 1;
        else {
          const rangeOffset = view.getUint16(ranges + mid * 2);
          if (rangeOffset === 0) glyph = (codePoint + view.getUint16(deltas + mid * 2)) & 0xffff;
          else {
            const where = ranges + mid * 2 + rangeOffset + (codePoint - view.getUint16(starts + mid * 2)) * 2;
            const raw = where + 1 < this.bytes.length ? view.getUint16(where) : 0;
            glyph = raw ? (raw + view.getUint16(deltas + mid * 2)) & 0xffff : 0;
          }
          break;
        }
      }
    }
    if (glyph >= this.numGlyphs) glyph = 0;
    this.glyphCache.set(codePoint, glyph);
    return glyph;
  }

  /** How far the pen moves after a glyph, in units of the font. */
  advance(glyph) {
    const hmtx = this.tables.get('hmtx').offset;
    const index = Math.min(glyph, this.numberOfHMetrics - 1);
    return this.view.getUint16(hmtx + index * 4);
  }

  // --------------------------------------------------------------------- kerning

  #readKerning() {
    this.kernLookups = [];
    const table = this.tables.get('GPOS');
    if (!table) return;
    const view = this.view;
    const gpos = table.offset;
    try {
      const scripts = gpos + view.getUint16(gpos + 4);
      const features = gpos + view.getUint16(gpos + 6);
      const lookups = gpos + view.getUint16(gpos + 8);
      // the features of Latin script (or of the font's default script), in its default language
      let script = 0;
      const scriptCount = view.getUint16(scripts);
      for (let i = 0; i < scriptCount; i++) {
        const record = scripts + 2 + i * 6;
        const tag = tagOf(view, record);
        if (tag === 'latn' || (tag === 'DFLT' && !script) || (!script && i === scriptCount - 1)) script = scripts + view.getUint16(record + 4);
        if (tag === 'latn') break;
      }
      const allowed = new Set();
      if (script) {
        let system = view.getUint16(script) ? script + view.getUint16(script) : 0;
        if (!system && view.getUint16(script + 2)) system = script + view.getUint16(script + 8);
        if (system) {
          const n = view.getUint16(system + 4);
          for (let k = 0; k < n; k++) allowed.add(view.getUint16(system + 6 + k * 2));
        }
      }
      const wanted = [];
      const featureCount = view.getUint16(features);
      for (let i = 0; i < featureCount; i++) {
        const record = features + 2 + i * 6;
        if (tagOf(view, record) !== 'kern' || (allowed.size && !allowed.has(i))) continue;
        const feature = features + view.getUint16(record + 4);
        const n = view.getUint16(feature + 2);
        for (let k = 0; k < n; k++) {
          const index = view.getUint16(feature + 4 + k * 2);
          if (!wanted.includes(index)) wanted.push(index);
        }
      }
      wanted.sort((a, b) => a - b);
      const lookupCount = view.getUint16(lookups);
      for (const index of wanted) {
        if (index >= lookupCount) continue;
        const lookup = lookups + view.getUint16(lookups + 2 + index * 2);
        const type = view.getUint16(lookup);
        const subCount = view.getUint16(lookup + 4);
        const subtables = [];
        for (let s = 0; s < subCount; s++) {
          let sub = lookup + view.getUint16(lookup + 6 + s * 2);
          let subType = type;
          if (type === 9) {   // a subtable that only points further
            subType = view.getUint16(sub + 2);
            sub += view.getUint32(sub + 4);
          }
          if (subType === 2) subtables.push(sub);
        }
        if (subtables.length) this.kernLookups.push(subtables);
      }
    } catch {
      // a font with a broken kerning table is set without kerning
      this.kernLookups = [];
    }
  }

  #coverage(at, glyph) {
    const view = this.view;
    const format = view.getUint16(at);
    const count = view.getUint16(at + 2);
    let low = 0;
    let high = count - 1;
    if (format === 1) {
      while (low <= high) {
        const mid = (low + high) >> 1;
        const value = view.getUint16(at + 4 + mid * 2);
        if (glyph < value) high = mid - 1; else if (glyph > value) low = mid + 1; else return mid;
      }
      return -1;
    }
    while (low <= high) {
      const mid = (low + high) >> 1;
      const range = at + 4 + mid * 6;
      if (glyph < view.getUint16(range)) high = mid - 1;
      else if (glyph > view.getUint16(range + 2)) low = mid + 1;
      else return view.getUint16(range + 4) + glyph - view.getUint16(range);
    }
    return -1;
  }

  #classOf(at, glyph) {
    const view = this.view;
    const format = view.getUint16(at);
    if (format === 1) {
      const start = view.getUint16(at + 2);
      const count = view.getUint16(at + 4);
      return glyph >= start && glyph < start + count ? view.getUint16(at + 6 + (glyph - start) * 2) : 0;
    }
    let low = 0;
    let high = view.getUint16(at + 2) - 1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      const range = at + 4 + mid * 6;
      if (glyph < view.getUint16(range)) high = mid - 1;
      else if (glyph > view.getUint16(range + 2)) low = mid + 1;
      else return view.getUint16(range + 4);
    }
    return 0;
  }

  /** How much closer (negative) or further apart two glyphs stand than their widths say, in units of the font. */
  kern(left, right) {
    if (!this.kernLookups.length) return 0;
    const key = left * 65536 + right;
    const known = this.kernCache.get(key);
    if (known !== undefined) return known;
    const view = this.view;
    let total = 0;
    const size = (format) => { let bits = 0; for (let f = format; f; f >>= 1) bits += f & 1; return bits * 2; };
    // where the "move the pen" number sits in a value record, or -1 when the record has none
    const advanceAt = (format) => (format & 4 ? ((format & 1) + ((format >> 1) & 1)) * 2 : -1);
    for (const subtables of this.kernLookups) {
      for (const sub of subtables) {
        const index = this.#coverage(sub + view.getUint16(sub + 2), left);
        if (index < 0) continue;
        const format = view.getUint16(sub);
        const format1 = view.getUint16(sub + 4);
        const format2 = view.getUint16(sub + 6);
        const at1 = advanceAt(format1);
        if (format === 1) {
          if (index >= view.getUint16(sub + 8)) continue;
          const set = sub + view.getUint16(sub + 10 + index * 2);
          const record = 2 + size(format1) + size(format2);
          let low = 0;
          let high = view.getUint16(set) - 1;
          let found = false;
          while (low <= high) {
            const mid = (low + high) >> 1;
            const pair = set + 2 + mid * record;
            const second = view.getUint16(pair);
            if (right < second) high = mid - 1;
            else if (right > second) low = mid + 1;
            else { if (at1 >= 0) total += view.getInt16(pair + 2 + at1); found = true; break; }
          }
          if (found) break;
        } else if (format === 2) {
          const class1 = this.#classOf(sub + view.getUint16(sub + 8), left);
          const class2 = this.#classOf(sub + view.getUint16(sub + 10), right);
          const count1 = view.getUint16(sub + 12);
          const count2 = view.getUint16(sub + 14);
          if (class1 < count1 && class2 < count2 && at1 >= 0) {
            const record = size(format1) + size(format2);
            total += view.getInt16(sub + 16 + (class1 * count2 + class2) * record + at1);
          }
          break;
        }
      }
    }
    this.kernCache.set(key, total);
    return total;
  }

  // ---------------------------------------------------------------------- subset

  #glyphRange(glyph) {
    const loca = this.tables.get('loca').offset;
    const view = this.view;
    if (this.longLoca) return [view.getUint32(loca + glyph * 4), view.getUint32(loca + glyph * 4 + 4)];
    return [view.getUint16(loca + glyph * 2) * 2, view.getUint16(loca + glyph * 2 + 2) * 2];
  }

  /** The glyphs a glyph is built from (an accented letter from a letter and an accent), itself included. */
  #withParts(glyph, into) {
    if (glyph >= this.numGlyphs || into.has(glyph)) return;
    into.add(glyph);
    const [from, to] = this.#glyphRange(glyph);
    if (to - from < 10) return;
    const view = this.view;
    const base = this.tables.get('glyf').offset + from;
    if (view.getInt16(base) >= 0) return;
    let at = base + 10;
    for (let guard = 0; guard < 64; guard++) {
      const flags = view.getUint16(at);
      this.#withParts(view.getUint16(at + 2), into);
      at += 4 + (flags & 0x0001 ? 4 : 2) + (flags & 0x0008 ? 2 : flags & 0x0040 ? 4 : flags & 0x0080 ? 8 : 0);
      if (!(flags & 0x0020)) break;
    }
  }

  /**
   * The same font with only these glyphs drawn. Every glyph keeps its number, so text set with the
   * whole font shows the same with the small one.
   * @param {Iterable<number>} glyphs
   * @returns {Uint8Array}
   */
  subset(glyphs) {
    const keep = new Set();
    this.#withParts(0, keep);
    for (const glyph of glyphs) this.#withParts(glyph, keep);

    const glyfAt = this.tables.get('glyf').offset;
    const parts = [];
    const offsets = new Uint32Array(this.numGlyphs + 1);
    let length = 0;
    for (let glyph = 0; glyph < this.numGlyphs; glyph++) {
      offsets[glyph] = length;
      if (!keep.has(glyph)) continue;
      const [from, to] = this.#glyphRange(glyph);
      if (to <= from) continue;
      const data = this.bytes.subarray(glyfAt + from, glyfAt + to);
      parts.push([length, data]);
      length += (data.length + 3) & ~3;
    }
    offsets[this.numGlyphs] = length;
    const glyf = new Uint8Array(length);
    for (const [at, data] of parts) glyf.set(data, at);

    const loca = new Uint8Array((this.numGlyphs + 1) * 4);
    const locaView = new DataView(loca.buffer);
    offsets.forEach((offset, index) => locaView.setUint32(index * 4, offset));

    const copy = (tag) => {
      const table = this.tables.get(tag);
      return this.bytes.slice(table.offset, table.offset + table.length);
    };
    const head = copy('head');
    const headView = new DataView(head.buffer);
    headView.setUint32(8, 0);       // the checksum of the whole file: filled in below
    headView.setInt16(50, 1);       // long offsets in "loca"
    // a "post" table without glyph names: a reader of the PDF never asks for them
    const post = new Uint8Array(32);
    new DataView(post.buffer).setUint32(0, 0x00030000);

    const tables = [['glyf', glyf], ['head', head], ['hhea', copy('hhea')], ['hmtx', copy('hmtx')], ['loca', loca], ['maxp', copy('maxp')], ['post', post]];
    // what the instructions of a hinted font need; a font without hinting has none of these
    for (const tag of ['cvt ', 'fpgm', 'prep']) if (this.tables.has(tag)) tables.push([tag, copy(tag)]);
    tables.sort((a, b) => (a[0] < b[0] ? -1 : 1));

    const count = tables.length;
    let size = 12 + count * 16;
    for (const [, data] of tables) size += (data.length + 3) & ~3;
    const out = new Uint8Array(size);
    const view = new DataView(out.buffer);
    const power = 2 ** Math.floor(Math.log2(count));
    view.setUint32(0, 0x00010000);
    view.setUint16(4, count);
    view.setUint16(6, power * 16);
    view.setUint16(8, Math.log2(power));
    view.setUint16(10, count * 16 - power * 16);

    const sum = (data) => {
      let total = 0;
      const padded = (data.length + 3) & ~3;
      for (let i = 0; i < padded; i += 4) {
        total = (total + (((data[i] || 0) << 24) | ((data[i + 1] || 0) << 16) | ((data[i + 2] || 0) << 8) | (data[i + 3] || 0))) >>> 0;
      }
      return total;
    };
    let at = 12 + count * 16;
    let headAt = 0;
    tables.forEach(([tag, data], index) => {
      const record = 12 + index * 16;
      for (let k = 0; k < 4; k++) view.setUint8(record + k, tag.charCodeAt(k));
      view.setUint32(record + 4, sum(data));
      view.setUint32(record + 8, at);
      view.setUint32(record + 12, data.length);
      out.set(data, at);
      if (tag === 'head') headAt = at;
      at += (data.length + 3) & ~3;
    });
    view.setUint32(headAt + 8, (0xb1b0afba - sum(out)) >>> 0);
    return out;
  }
}
