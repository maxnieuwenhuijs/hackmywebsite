// layout.mjs - puts blocks on pages.
//
// A document is a list of blocks: a paragraph, a box with blocks in it, a row of columns, a
// drawing. Every block can say how high it is at a width, and some can be divided over two pages.
// The flow places them one under the other and starts a new page where a block does not fit,
// by these rules:
//
//   - a block marked keepNext never ends a page: a heading stays with what it heads
//   - a paragraph leaves at least two lines behind and takes at least two along
//   - a box that goes on at the next page is closed and opened again there, with its header
//     repeated when it has one
//   - a row of columns and a drawing stay whole
//
// Space between two blocks is the larger of what the upper asks below and the lower asks above,
// and there is none at the top of a page.

export class Block {
  constructor(options = {}) {
    this.gapBefore = options.gapBefore ?? 0;
    this.gapAfter = options.gapAfter ?? 0;
    this.keepNext = Boolean(options.keepNext);
    /** Start on a new page. */
    this.breakBefore = Boolean(options.breakBefore);
    /** Start on a new page when less than this much of the page is left. */
    this.needs = options.needs ?? 0;
  }

  measure() { return 0; }

  /** The least height that has to fit on a page before this block may be divided there. */
  minHead(width) { return this.measure(width); }

  /** Two blocks, the first at most `available` high, or null when this block stays whole. */
  split() { return null; }

  draw() {}
}

// ------------------------------------------------------------------------ text

export class Para extends Block {
  /**
   * @param {import('./text.mjs').Type} type
   * @param {Array<{ text: string, style: object }>|string} spans
   * @param {object} options lineHeight, style (when spans is a string), align, maxLines, balance,
   *   indent (room at the left), marker ({ draw(page, x, y, lineHeight) }, drawn in the indent of the first line)
   */
  constructor(type, spans, options = {}) {
    super(options);
    this.type = type;
    this.spans = typeof spans === 'string' ? [{ text: spans, style: options.style }] : spans;
    this.options = options;
    this.lineHeight = options.lineHeight ?? (this.spans[0]?.style?.size || 10) * 1.45;
    this.indent = options.indent ?? 0;
    this.marker = options.marker || null;
    this.cache = null;
  }

  lines(width) {
    if (this.cache && this.cache.width === width) return this.cache.lines;
    const inner = Math.max(20, Math.min(width, this.options.maxWidth ?? Infinity) - this.indent);
    const { align, maxLines, balance, more } = this.options;
    const lines = balance ? this.type.balanced(this.spans, inner, { align, maxLines, more }) : this.type.lines(this.spans, inner, { align, maxLines, more });
    this.cache = { width, lines };
    return lines;
  }

  /** True when maxLines leaves text out at this width. */
  wasCut(width) {
    if (!this.options.maxLines) return false;
    const inner = Math.max(20, Math.min(width, this.options.maxWidth ?? Infinity) - this.indent);
    return this.type.lines(this.spans, inner, {}).length > this.options.maxLines;
  }

  measure(width) { return this.lines(width).length * this.lineHeight; }

  minHead(width) {
    const count = this.lines(width).length;
    return (count <= 3 ? count : 2) * this.lineHeight;
  }

  split(width, available) {
    const lines = this.lines(width);
    let take = Math.floor((available + 0.01) / this.lineHeight);
    if (take >= lines.length) return null;
    if (lines.length - take < 2) take = lines.length - 2;
    if (take < 2) return null;
    const part = (slice, first) => {
      const para = new Para(this.type, this.spans, { ...this.options, gapBefore: first ? this.gapBefore : 0, gapAfter: first ? 0 : this.gapAfter, keepNext: first ? false : this.keepNext, breakBefore: false, needs: 0 });
      para.cache = { width, lines: slice };
      para.lineHeight = this.lineHeight;
      para.marker = first ? this.marker : null;
      return para;
    };
    return [part(lines.slice(0, take), true), part(lines.slice(take), false)];
  }

  draw(page, x, y, width) {
    const lines = this.lines(width);
    const style = this.spans[0]?.style || this.options.style;
    const baseline = style ? this.type.baseline(style, this.lineHeight) : this.lineHeight * 0.75;
    if (this.marker) this.marker.draw(page, x, y, this.lineHeight);
    lines.forEach((line, index) => this.type.draw(page, line, x + this.indent, y + index * this.lineHeight + baseline));
  }
}

// ------------------------------------------------------------------------ a box of blocks

const sides = (pad) => (Array.isArray(pad) ? [pad[0], pad[1] ?? pad[0], pad[2] ?? pad[0], pad[3] ?? pad[1] ?? pad[0]] : [pad, pad, pad, pad]);

export class Box extends Block {
  /**
   * Blocks under each other, with an optional background, border and coloured rule at the left.
   * @param {Block[]} children
   * @param {object} options pad (number or [top, right, bottom, left]), fill, line (border colour),
   *   lineWidth, rule ({ color, width }), radius, repeat (a block shown again where the box goes on),
   *   whole (never divide)
   */
  constructor(children, options = {}) {
    super(options);
    this.children = children.filter(Boolean);
    this.options = options;
    [this.padTop, this.padRight, this.padBottom, this.padLeft] = sides(options.pad ?? 0);
    this.openTop = Boolean(options.openTop);
    this.openBottom = Boolean(options.openBottom);
    this.cache = null;
  }

  inner(width) { return width - this.padLeft - this.padRight; }

  place(width) {
    if (this.cache && this.cache.width === width) return this.cache;
    const inner = this.inner(width);
    const rows = [];
    let y = this.padTop;
    this.children.forEach((child, index) => {
      if (index) y += Math.max(this.children[index - 1].gapAfter, child.gapBefore);
      const height = child.measure(inner);
      rows.push({ child, y, height });
      y += height;
    });
    this.cache = { width, rows, height: y + this.padBottom };
    return this.cache;
  }

  measure(width) { return this.place(width).height; }

  minHead(width) {
    if (this.options.whole) return this.measure(width);
    const inner = this.inner(width);
    let height = this.padTop + this.padBottom;
    for (let i = 0; i < this.children.length; i++) {
      const child = this.children[i];
      if (i) height += Math.max(this.children[i - 1].gapAfter, child.gapBefore);
      if (child.keepNext && i + 1 < this.children.length) { height += child.measure(inner); continue; }
      height += child.minHead(inner);
      break;
    }
    return height;
  }

  split(width, available) {
    if (this.options.whole) return null;
    const { rows } = this.place(width);
    const inner = this.inner(width);
    const room = available - this.padBottom;
    let head = [];
    let tail = [];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (row.y + row.height <= room + 0.01) { head.push(row.child); continue; }
      const left = room - row.y;
      const parts = left >= row.child.minHead(inner) ? row.child.split(inner, left) : null;
      if (parts) { head.push(parts[0]); tail = [parts[1], ...this.children.slice(i + 1)]; } else tail = this.children.slice(i);
      break;
    }
    if (!tail.length) return null;
    // a block that must stay with the next one goes along to the next page
    while (head.length && head[head.length - 1].keepNext) tail.unshift(head.pop());
    // a single last row does not go to the next page alone: it takes the row before it along
    if (tail.length === 1 && head.length >= 3 && this.children.includes(tail[0]) && this.children.includes(head[head.length - 1])) {
      tail.unshift(head.pop());
      while (head.length && head[head.length - 1].keepNext) tail.unshift(head.pop());
    }
    if (!head.length) return null;
    const repeat = this.options.repeat;
    const first = new Box(head, { ...this.options, gapAfter: 0, keepNext: false, openBottom: true });
    const second = new Box(repeat ? [repeat, ...tail] : tail, { ...this.options, gapBefore: 0, breakBefore: false, needs: 0, openTop: true });
    first.openTop = this.openTop;
    second.openBottom = this.openBottom;
    return [first, second];
  }

  draw(page, x, y, width, flow, forcedHeight) {
    const { rows, height: own } = this.place(width);
    const height = Math.max(own, forcedHeight || 0);
    const { fill, line, lineWidth = 0.75, rule, radius = 0 } = this.options;
    const closed = !this.openTop && !this.openBottom;
    if (fill || (line && closed)) {
      page.rect(x, y, width, height, { fill, stroke: closed ? line : undefined, lineWidth, radius: closed ? radius : 0 });
    }
    if (line && !closed) {
      const style = { color: line, width: lineWidth };
      page.line(x, y, x, y + height, style);
      page.line(x + width, y, x + width, y + height, style);
      if (!this.openTop) page.line(x, y, x + width, y, style);
      if (!this.openBottom) page.line(x, y + height, x + width, y + height, style);
    }
    if (rule) page.rect(x, y, rule.width ?? 2.5, height, { fill: rule.color });
    const inner = this.inner(width);
    for (const row of rows) row.child.draw(page, x + this.padLeft, y + row.y, inner, flow);
  }
}

// ------------------------------------------------------------------------ columns

export class Row extends Block {
  /**
   * Blocks beside each other. A row stays whole.
   * @param {Array<{ block: Block, width?: number, flex?: number, align?: 'top'|'middle'|'bottom' }>} cells
   *   `width` in points, or `flex` for a share of what is left (1 when neither is given)
   * @param {object} options gap, pad ([top, bottom]), rule (colour of a hairline under the row), fill, stretch
   *   (boxes in the cells grow to the height of the row)
   */
  constructor(cells, options = {}) {
    super(options);
    this.cells = cells.filter((cell) => cell && cell.block);
    this.options = options;
    this.gap = options.gap ?? 12;
    [this.padTop, this.padBottom] = Array.isArray(options.pad) ? options.pad : [options.pad ?? 0, options.pad ?? 0];
    this.cache = null;
  }

  place(width) {
    if (this.cache && this.cache.width === width) return this.cache;
    const fixed = this.cells.reduce((sum, cell) => sum + (cell.width ?? 0), 0);
    const shares = this.cells.reduce((sum, cell) => sum + (cell.width === undefined ? cell.flex ?? 1 : 0), 0);
    const free = Math.max(0, width - fixed - this.gap * (this.cells.length - 1));
    let x = 0;
    const columns = this.cells.map((cell) => {
      const w = cell.width ?? (free * (cell.flex ?? 1)) / (shares || 1);
      const column = { cell, x, width: w, height: cell.block.measure(w) };
      x += w + this.gap;
      return column;
    });
    const inner = Math.max(0, ...columns.map((column) => column.height));
    this.cache = { width, columns, inner, height: inner + this.padTop + this.padBottom };
    return this.cache;
  }

  measure(width) { return this.place(width).height; }

  draw(page, x, y, width, flow) {
    const { columns, inner, height } = this.place(width);
    if (this.options.fill) page.rect(x, y, width, height, { fill: this.options.fill, radius: this.options.radius || 0 });
    for (const column of columns) {
      const spare = inner - column.height;
      const dy = column.cell.align === 'middle' ? spare / 2 : column.cell.align === 'bottom' ? spare : 0;
      column.cell.block.draw(page, x + column.x, y + this.padTop + dy, column.width, flow, this.options.stretch ? inner : undefined);
    }
    if (this.options.rule) page.line(x, y + height, x + width, y + height, { color: this.options.rule, width: 0.6 });
  }
}

// ------------------------------------------------------------------------ drawings and marks

export class Draw extends Block {
  /**
   * @param {number|((width: number) => number)} height
   * @param {(page, x, y, width, flow) => void} paint
   */
  constructor(height, paint, options = {}) {
    super(options);
    this.height = height;
    this.paint = paint;
  }

  measure(width) { return typeof this.height === 'function' ? this.height(width) : this.height; }

  draw(page, x, y, width, flow) { this.paint(page, x, y, width, flow); }
}

export class Anchor extends Block {
  /** A named place: links, the contents and the bookmarks point at it. It takes no room. */
  constructor(name, options = {}) {
    super({ ...options, keepNext: true });
    this.name = name;
    this.options = options;
  }

  draw(page, x, y, width, flow) { if (flow) flow.mark(this.name, page, y, this.options); }
}

// ------------------------------------------------------------------------ the flow

export class Flow {
  /**
   * @param {import('./writer.mjs').PdfDoc} doc
   * @param {{ width: number, height: number, left: number, right: number, top: number, bottom: number }} sheet
   */
  constructor(doc, sheet) {
    this.doc = doc;
    this.sheet = sheet;
    this.width = sheet.width - sheet.left - sheet.right;
    this.floor = sheet.height - sheet.bottom;
    this.page = null;
    this.y = 0;
    /** name -> number of the page it is on (1 is the first). */
    this.places = new Map();
    /** Blocks that did not fit a page and could not be divided. */
    this.overflow = [];
    /** Named places that start a chapter, in order: { name, title, page }. */
    this.chapters = [];
  }

  newPage() {
    this.page = this.doc.addPage(this.sheet.width, this.sheet.height);
    this.y = this.sheet.top;
    return this.page;
  }

  atTop() { return !this.page || this.y <= this.sheet.top + 0.01; }

  mark(name, page, y, options = {}) {
    if (this.places.has(name)) return;
    this.doc.anchor(name, page, y);
    this.places.set(name, page.index + 1);
    if (options.bookmark) this.doc.bookmark(options.bookmark, name, options.level ?? 0);
    if (options.chapter) this.chapters.push({ name, title: options.chapter, page: page.index + 1 });
  }

  /** Places blocks one under the other, from where the flow is. */
  run(blocks) {
    const queue = blocks.filter(Boolean);
    const width = this.width;
    if (!this.page) this.newPage();
    let above = 0;   // the room the block above asks under itself
    for (let i = 0; i < queue.length; i++) {
      let block = queue[i];
      if (block.breakBefore && !this.atTop()) { this.newPage(); above = 0; }
      for (let guard = 0; guard < 400; guard++) {
        const top = this.atTop();
        const gap = top ? 0 : Math.max(above, block.gapBefore);
        const room = this.floor - this.y - gap;
        const height = block.measure(width);
        // what has to fit here: the block, and with it the start of what it must stay with
        let need = height;
        let last = block;
        for (let j = i + 1; last.keepNext && j < queue.length; j++) {
          const next = queue[j];
          if (next.breakBefore) break;
          need += Math.max(last.gapAfter, next.gapBefore) + (next.keepNext ? next.measure(width) : next.minHead(width));
          last = next;
        }
        if (!top && block.needs && room < block.needs) { this.newPage(); above = 0; continue; }
        const place = (piece) => {
          piece.draw(this.page, this.sheet.left, this.y + gap, width, this);
          this.y += gap + piece.measure(width);
          above = piece.gapAfter;
        };
        if (need <= room + 0.01) { place(block); break; }
        if (height > room + 0.01) {
          const parts = room >= block.minHead(width) ? block.split(width, room) : null;
          if (parts) {
            place(parts[0]);
            this.newPage();
            above = 0;
            block = parts[1];
            continue;
          }
        }
        if (!top) { this.newPage(); above = 0; continue; }
        // at the top of an empty page and still too large
        if (height > room + 0.01) this.overflow.push({ page: this.page.index + 1, height, room });
        place(block);
        break;
      }
    }
  }
}
