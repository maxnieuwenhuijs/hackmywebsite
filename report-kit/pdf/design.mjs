// design.mjs - how the PDF looks: the sheet, the colours, the type sizes and the small drawings.
//
// White paper, the blue of the logo for drawings, big numbers and small labels, a light blue tint
// for panels, and the kit's own severity colours for the marks that carry a severity. No
// transparency and no effects. Change a number here and the whole document follows.

import { Draw } from './layout.mjs';
import { WORDMARK_NAME, WORDMARK_AI } from './wordmark.mjs';

/** An A4 page in points, and where the text may stand. */
export const SHEET = { width: 595.28, height: 841.89, left: 56, right: 56, top: 78, bottom: 66 };

export const C = {
  blue: '#155DFC',
  tint: '#EEF4FF',
  tintLine: '#D3E2FC',
  ink: '#0F172A',
  text: '#27364B',
  muted: '#64748B',
  faint: '#94A3B8',
  line: '#E2E8F0',
  lineStrong: '#CBD5E1',
  well: '#F8FAFC',
  white: '#FFFFFF',
  ok: '#059669',
  crit: '#DC2626',
  // the kit's colours of a severity, as the report on screen shows them
  sev: { kritiek: '#991B1B', hoog: '#EF4444', middel: '#F59E0B', laag: '#3B82F6', info: '#94A3B8' },
  chip: {
    kritiek: { fill: '#DC2626', line: '#DC2626', ink: '#FFFFFF' },
    hoog: { fill: '#FEF2F2', line: '#FECACA', ink: '#B91C1C' },
    middel: { fill: '#FFFBEB', line: '#FDE68A', ink: '#B45309' },
    laag: { fill: '#EFF6FF', line: '#BFDBFE', ink: '#1D4ED8' },
    info: { fill: '#F1F5F9', line: '#E2E8F0', ink: '#64748B' },
    plain: { fill: '#EEF4FF', line: '#D3E2FC', ink: '#155DFC' },
  },
  zone: ['#F1F5F9', '#FCEFEF', '#F9DEDE', '#F4C7C7'],
  meter: ['#FACC15', '#F59E0B', '#EA580C', '#B91C1C', '#7F1D1D'],
  meterInk: ['#A16207', '#B45309', '#C2410C', '#B91C1C', '#7F1D1D'],
  meterOff: '#D5DCE6',
};

/** The type of the document. `family` names a list of fonts, see pdf.mjs. */
export const T = {
  eyebrow: { family: 'bold', size: 7.4, color: C.blue, tracking: 0.1, upper: true },
  label: { family: 'bold', size: 7, color: C.muted, tracking: 0.08, upper: true },
  h2: { family: 'display', size: 23, color: C.ink, tracking: -0.018 },
  h3: { family: 'bold', size: 12, color: C.ink, tracking: -0.005 },
  h4: { family: 'bold', size: 9.2, color: C.ink },
  h5: { family: 'bold', size: 8, color: C.ink },
  lede: { family: 'body', size: 10.6, color: C.muted },
  lead: { family: 'bold', size: 10.6, color: C.ink },
  body: { family: 'body', size: 9.4, color: C.text },
  small: { family: 'body', size: 8.2, color: C.muted },
  tiny: { family: 'body', size: 7.2, color: C.faint },
  mono: { family: 'mono', size: 7.3, color: '#334155' },
  number: { family: 'bold', size: 30, color: C.blue, tracking: -0.025 },
  chip: { family: 'bold', size: 7, color: C.ink, tracking: 0.02 },
};

/** The line height that goes with a style. */
export const leading = (style) => {
  if (style.family === 'display') return style.size * 1.18;
  if (style.family === 'mono') return style.size * 1.48;
  if (style.upper) return style.size * 1.5;
  return style.size >= 11 ? style.size * 1.36 : style.size * 1.52;
};

// ------------------------------------------------------------------------ the logo

const MARK_INK = 'M4 7l6.5 5L4 17';
const MARK_BLUE = 'M13 17h7';

/**
 * The logo: the prompt mark, the name and ".ai" in blue. `size` is the letter size of the name;
 * `baseline` the y its letters stand on. Returns the width.
 */
export function drawLogo(page, x, baseline, size) {
  const mark = size * 1.3;
  const top = baseline - size * 0.36 - mark / 2;
  const stroke = { x, y: top, scale: mark / 24, lineWidth: (1.75 * mark) / 24, cap: 'round', join: 'round' };
  page.path(MARK_INK, { ...stroke, stroke: C.ink });
  page.path(MARK_BLUE, { ...stroke, stroke: C.blue });
  const nameX = x + mark + size * 0.28;
  const scale = size / 1000;
  page.path(WORDMARK_NAME.d, { x: nameX, y: baseline, scale, flip: true, fill: C.ink });
  page.path(WORDMARK_AI.d, { x: nameX + WORDMARK_NAME.width * scale, y: baseline, scale, flip: true, fill: C.blue });
  return nameX + (WORDMARK_NAME.width + WORDMARK_AI.width) * scale - x;
}

// ------------------------------------------------------------------------ icons

/** One of the report's own line drawings (24 by 24), `size` points wide, its top left at x, y. */
export function drawIcon(page, paths, x, y, size, colour = C.blue, weight = 1.75) {
  if (!paths) return;
  for (const d of paths) {
    page.path(d, { x, y, scale: size / 24, stroke: colour, lineWidth: (weight * size) / 24, cap: 'round', join: 'round' });
  }
}

/** What a paragraph shows in its left margin: an icon beside its first line. */
export const iconMarker = (paths, size = 11, colour = C.blue, inset = 0) => ({
  draw(page, x, y, lineHeight) { drawIcon(page, paths, x + inset, y + (lineHeight - size) / 2, size, colour); },
});

/** A small filled circle beside the first line: the bullet of a list. */
export const dotMarker = (colour = C.blue, radius = 1.5, inset = 4) => ({
  draw(page, x, y, lineHeight) { page.circle(x + inset, y + lineHeight / 2, radius, { fill: colour }); },
});

/** A piece of text beside the first line: the number of a list. */
export const textMarker = (type, text, style) => ({
  draw(page, x, y, lineHeight) {
    const line = type.fit(text, style, 40);
    type.draw(page, line, x, y + type.baseline(style, lineHeight));
  },
});

const SHIELD = 'M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z';
const SHIELD_MARKS = {
  alert: ['M12 8v4.4', 'M12 15.9h.01'],
  check: ['m8.8 12.2 2.2 2.2 4.4-4.6'],
  crack: ['M12.5 2.6 10.7 7.7l2.8 2.5-2.3 3.9 2 2.4-1.5 4.9'],
};

/** The shield of the intro, as a calm line drawing. `mark` is alert, check or crack. */
export function drawShield(page, x, y, size, mark) {
  const scale = size / 24;
  // a soft second shield behind the first gives the drawing some body without a shadow
  page.path(SHIELD, { x: x + size * 0.045, y: y + size * 0.05, scale, fill: C.tintLine });
  page.path(SHIELD, { x, y, scale, fill: C.white, stroke: C.blue, lineWidth: 0.62 * scale, join: 'round' });
  for (const d of SHIELD_MARKS[mark] || []) {
    page.path(d, { x, y, scale, stroke: C.blue, lineWidth: (mark === 'crack' ? 0.6 : 0.95) * scale, cap: 'round', join: 'round' });
  }
}

// ------------------------------------------------------------------------ chips

/** A small label with a severity colour. Returns its size and how to draw it. */
export function chip(type, label, tone = 'plain') {
  const colours = C.chip[tone] || C.chip.plain;
  const style = { ...T.chip, color: colours.ink };
  const padX = 5.5;
  const height = 13.5;
  const textWidth = type.width(label, style);
  const width = textWidth + padX * 2;
  return {
    width,
    height,
    draw(page, x, y) {
      page.rect(x, y, width, height, { fill: colours.fill, stroke: colours.line, lineWidth: 0.6, radius: 2 });
      type.draw(page, type.fit(label, style, textWidth + 1), x + padX, y + type.baseline(style, height));
    },
  };
}

/** A chip as a block of its own, at the left, the right or in the middle of its room. */
export function chipBlock(type, label, tone, { align = 'left', gapBefore = 0, gapAfter = 0, dy = 0 } = {}) {
  const item = chip(type, label, tone);
  return Object.assign(new Draw(item.height + dy, (page, x, y, width) => {
    const at = align === 'right' ? x + width - item.width : align === 'center' ? x + (width - item.width) / 2 : x;
    item.draw(page, at, y + dy);
  }, { gapBefore, gapAfter }), { natural: item.width });
}

// ------------------------------------------------------------------------ figures

/** Five small bars, `value` of them coloured, with what they measure above and the value beside. */
export function meter(type, label, value, valueText) {
  const level = Math.max(0, Math.min(5, Math.round(Number(value) || 0)));
  const labelStyle = { ...T.small, size: 7.6 };
  const valueStyle = { family: 'bold', size: 7.4, color: level ? C.meterInk[level - 1] : C.muted };
  return new Draw(25, (page, x, y) => {
    type.draw(page, type.fit(label, labelStyle, 170), x, y + 8);
    const barY = y + 15.5;
    for (let i = 0; i < 5; i++) {
      page.rect(x + i * 15, barY, 12.5, 5, { fill: i < level ? C.meter[level - 1] : C.meterOff, radius: 1 });
    }
    type.draw(page, type.fit(valueText, valueStyle, 90), x + 5 * 15 + 5, barY + 5.2);
  });
}

/**
 * The bar that divides the findings by severity, with its legend.
 * @param {Array<{ sev: string, n: number, label: string }>} parts
 */
export function severityBar(type, parts) {
  const shown = parts.filter((part) => part.n > 0);
  const total = shown.reduce((sum, part) => sum + part.n, 0);
  const numberStyle = { family: 'bold', size: 8, color: C.ink };
  const labelStyle = { ...T.small, size: 8 };
  // the legend may need a second line in a narrow column
  const items = shown.map((part) => ({ part, width: 9 + type.width(String(part.n), numberStyle) + 3 + type.width(part.label, labelStyle) + 12 }));
  const rowsFor = (width) => {
    const rows = [[]];
    let used = 0;
    for (const item of items) {
      if (used + item.width - 12 > width && rows[rows.length - 1].length) { rows.push([]); used = 0; }
      rows[rows.length - 1].push(item);
      used += item.width;
    }
    return rows;
  };
  return new Draw((width) => (total ? 8 + 9 + rowsFor(width).length * 13 : 0), (page, x, y, width) => {
    if (!total) return;
    const gap = 1.5;
    const usable = width - gap * (shown.length - 1);
    let at = x;
    shown.forEach((part, index) => {
      // every severity that occurs stays visible, however small its share
      const w = Math.max(3, (usable * part.n) / total);
      const rest = index === shown.length - 1 ? x + width - at : w;
      page.rect(at, y, Math.min(w, rest), 8, { fill: C.sev[part.sev] || C.faint, radius: 1.5 });
      at += w + gap;
    });
    rowsFor(width).forEach((row, line) => {
      let lx = x;
      const base = y + 8 + 9 + line * 13 + 8.5;
      for (const item of row) {
        page.circle(lx + 3, base - 2.8, 2.8, { fill: C.sev[item.part.sev] || C.faint });
        const number = String(item.part.n);
        type.draw(page, type.fit(number, numberStyle, 40), lx + 9, base);
        type.draw(page, type.fit(item.part.label, labelStyle, 120), lx + 9 + type.width(number, numberStyle) + 3, base);
        lx += item.width;
      }
    });
  });
}

const zoneOf = (ease, impact) => {
  const score = ease * impact;
  return score >= 20 ? 4 : score >= 12 ? 3 : score >= 6 ? 2 : 1;
};

/**
 * The risk map: five by five, damage upwards, ease of abuse to the right, one numbered marker
 * per finding. The same zones and the same rule as the map on screen.
 * @param {object} data
 * @param {Array<{ n: number, ease: number, impact: number, suspected: boolean }>} data.findings
 * @param {string[]} data.xLabels five names, from hard to easy
 * @param {string[]} data.yLabels five names, from small to large
 * @param {string} data.xTitle
 * @param {string} data.yTitle
 * @param {Map<string, string[]>} data.icons
 */
export function riskMap(type, data) {
  const tick = { family: 'body', size: 7.2, color: C.muted };
  const tickBold = { family: 'bold', size: 7.2, color: C.ink };
  const axis = { family: 'bold', size: 7.4, color: C.ink };
  const cells = new Map();
  for (const finding of data.findings) {
    const key = `${finding.ease}:${finding.impact}`;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(finding);
  }
  const busiest = Math.max(0, ...[...cells.values()].map((list) => list.length));
  const labelColumn = 70;
  const headHeight = 16;
  const footHeight = 30;
  const gap = 2;
  const grid = (width) => {
    const cellWidth = (width - labelColumn - gap * 4) / 5;
    // a marker of 14 points, smaller when a cell is crowded; the cells grow a little before the markers shrink
    let size = 14;
    let cellHeight = data.cellHeight || 44;
    const tallest = Math.max(62, cellHeight);
    const fits = (s, h) => Math.max(1, Math.floor((cellWidth - 8 + 2.5) / (s + 2.5))) * Math.max(1, Math.floor((h - 8 + 2.5) / (s + 2.5)));
    while (fits(size, cellHeight) < busiest && cellHeight < tallest) cellHeight += 6;
    while (fits(size, cellHeight) < busiest && size > 8.5) size -= 0.5;
    return { cellWidth, cellHeight, size, capacity: fits(size, cellHeight) };
  };
  return new Draw((width) => headHeight + grid(width).cellHeight * 5 + gap * 4 + footHeight, (page, x, y, width) => {
    const { cellWidth, cellHeight, size, capacity } = grid(width);
    const left = x + labelColumn;
    const top = y + headHeight;
    // the title of the vertical axis, above its labels
    drawIcon(page, data.icons.get('i-arrow-up'), x + labelColumn - 20, y + 0.5, 9, C.ink);
    const yTitle = type.fit(data.yTitle, axis, labelColumn - 24);
    type.draw(page, yTitle, x + labelColumn - 23 - yTitle.width, y + 8.5);
    for (let row = 0; row < 5; row++) {
      const impact = 5 - row;
      const cy = top + row * (cellHeight + gap);
      const number = type.fit(String(impact), tickBold, 12);
      type.draw(page, number, left - 9 - number.width, cy + cellHeight / 2 + 2.6);
      const name = type.fit(data.yLabels[impact - 1] || '', tick, labelColumn - 24);
      type.draw(page, name, left - 9 - number.width - 4 - name.width, cy + cellHeight / 2 + 2.6);
      for (let column = 0; column < 5; column++) {
        const ease = column + 1;
        const cx = left + column * (cellWidth + gap);
        page.rect(cx, cy, cellWidth, cellHeight, { fill: C.zone[zoneOf(ease, impact) - 1], radius: 2 });
        const list = (cells.get(`${ease}:${impact}`) || []).slice().sort((a, b) => a.n - b.n);
        if (!list.length) continue;
        const shown = list.length > capacity ? list.slice(0, capacity - 1) : list;
        const extra = list.length - shown.length;
        const marks = extra ? [...shown, { more: extra }] : shown;
        const perRow = Math.max(1, Math.floor((cellWidth - 8 + 2.5) / (size + 2.5)));
        const rows = Math.ceil(marks.length / perRow);
        const blockHeight = rows * size + (rows - 1) * 2.5;
        const markStyle = { family: 'bold', size: Math.max(5, size * 0.5), color: C.white };
        marks.forEach((mark, index) => {
          const r = Math.floor(index / perRow);
          const inRow = Math.min(perRow, marks.length - r * perRow);
          const rowWidth = inRow * size + (inRow - 1) * 2.5;
          const mx = cx + (cellWidth - rowWidth) / 2 + (index % perRow) * (size + 2.5);
          const my = cy + (cellHeight - blockHeight) / 2 + r * (size + 2.5);
          if (mark.more) {
            const more = type.fit(`+${mark.more}`, { ...markStyle, color: C.ink }, size + 6);
            type.draw(page, more, mx + (size - more.width) / 2, my + size / 2 + markStyle.size * 0.36);
            return;
          }
          if (mark.suspected) page.rect(mx + 0.3, my + 0.3, size - 0.6, size - 0.6, { fill: C.white, stroke: C.ink, lineWidth: 0.6, dash: [1.6, 1.2], radius: 2 });
          else page.rect(mx, my, size, size, { fill: C.ink, radius: 2 });
          const number = type.fit(String(mark.n), { ...markStyle, color: mark.suspected ? C.ink : C.white }, size);
          type.draw(page, number, mx + (size - number.width) / 2, my + size / 2 + markStyle.size * 0.36);
          page.link(mx, my, size, size, { anchor: `punt-${mark.n}` });
        });
      }
    }
    // the labels of the horizontal axis and its title
    const bottom = top + 5 * cellHeight + 4 * gap;
    for (let column = 0; column < 5; column++) {
      const cx = left + column * (cellWidth + gap);
      const number = String(column + 1);
      const name = data.xLabels[column] || '';
      const numberWidth = type.width(number, tickBold);
      const nameLine = type.fit(name, tick, cellWidth - numberWidth - 6);
      const start = cx + (cellWidth - numberWidth - 4 - nameLine.width) / 2;
      type.draw(page, type.fit(number, tickBold, 12), start, bottom + 11);
      type.draw(page, nameLine, start + numberWidth + 4, bottom + 11);
    }
    const xTitle = type.fit(data.xTitle, axis, 260);
    const titleX = x + width - xTitle.width - 13;
    type.draw(page, xTitle, titleX, bottom + 25);
    drawIcon(page, data.icons.get('i-arrow'), x + width - 10, bottom + 17, 9, C.ink);
  });
}

/**
 * The legend of the risk map: the four zones and the two kinds of marker.
 * @param {string[]} zones the names of the zones, from urgent to calm
 * @param {string[]} kinds the names of a confirmed and a suspected marker
 */
export function riskLegend(type, zones, kinds) {
  const style = { ...T.small, size: 7.6 };
  return new Draw(14, (page, x, y) => {
    let at = x;
    zones.forEach((name, index) => {
      page.rect(at, y + 2, 9, 9, { fill: C.zone[3 - index] || C.zone[0], stroke: C.lineStrong, lineWidth: 0.4, radius: 1.5 });
      type.draw(page, type.fit(name, style, 120), at + 13, y + 9.6);
      at += 13 + type.width(name, style) + 14;
    });
    at += 6;
    kinds.forEach((name, index) => {
      if (index === 0) page.rect(at, y + 2, 9, 9, { fill: C.ink, radius: 1.5 });
      else page.rect(at + 0.3, y + 2.3, 8.4, 8.4, { fill: C.white, stroke: C.ink, lineWidth: 0.6, dash: [1.6, 1.2], radius: 1.5 });
      type.draw(page, type.fit(name, style, 120), at + 13, y + 9.6);
      at += 13 + type.width(name, style) + 14;
    });
  });
}

/** A thin line across the column. */
export const hairline = (options = {}) => new Draw(0.6, (page, x, y, width) => {
  page.line(x, y + 0.3, x + width, y + 0.3, { color: options.color || C.line, width: 0.6 });
}, options);
