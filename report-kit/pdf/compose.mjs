// compose.mjs - the typesetter: turns a finished report into a composed A4 document.
//
// It reads the report a customer gets (the HTML that passed the copy gate) and sets the same words
// as a document: a cover, a contents page, chapters that start on a new page, findings with their
// number in the margin, a risk map drawn as a figure, running heads and page numbers. It writes
// no sentence of its own: the few words a document needs and a web page does not (see COPY) are
// the only ones that do not come from the report.
//
// The rules that pick the composition are in RULES. A known part of the report (the numbers of the
// overview, the plan, a finding) has its own composition; anything else, also a part a later
// version of the report adds, is set by the general rules for headings, paragraphs, lists and boxes.
//
// A document is set twice: the first time to learn on which page everything lands, the second
// time with those page numbers in the contents. After that the result is checked (checkDocument)
// and a document that fails is not handed out.

import { PdfDoc } from './writer.mjs';
import { Type } from './text.mjs';
import { Flow, Para, Box, Row, Draw, Anchor } from './layout.mjs';
import { parse, find, all, kids, text, rawText, matches, hasClass, styleOf, symbols, iconOf } from './read.mjs';
import {
  SHEET, C, T, leading, drawLogo, drawIcon, drawShield, iconMarker, dotMarker, textMarker,
  chip, chipBlock, meter, severityBar, riskMap, riskLegend, hairline,
} from './design.mjs';
import { factsFromHtml, planStory, stripStory } from '../story.mjs';

export class PdfError extends Error {
  /** @param {'input'|'unsupported'|'layout'} code */
  constructor(code, message) { super(`pdf: ${message}`); this.name = 'PdfError'; this.code = code; }
}

// ---------------------------------------------------------------------------------------------
// The rules. Change a number here and every document follows.
// ---------------------------------------------------------------------------------------------
export const RULES = Object.freeze({
  contentsFrom: 4,        // a report with this many findings or more gets a contents page
  contentsFindings: 14,   // the contents names every finding up to this many
  tableFrom: 7,           // from this many findings the chapter opens with a table of all of them
  // How much evidence a finding shows. A short report has room for more; a long one stays readable.
  // `blocks` is how many pieces of evidence, `lines` how many lines each.
  evidence: [{ upTo: 8, blocks: 4, lines: 18 }, { upTo: 20, blocks: 3, lines: 12 }, { upTo: Infinity, blocks: 3, lines: 9 }],
  longColumn: 520,        // cause and solution stand side by side up to this many characters each
  findingNeeds: 340,      // a finding starts on a page when its plain-language part fits there, or at least this much
  priorities: 5,          // the overview names this many findings, the first of the report
  mapCell: 70,            // the height of a cell of the risk map, which has a page of its own
  maxMissing: 0.02,       // more characters than this share that the fonts cannot show: no document
  maxPages: 600,
});

// The few words the report itself does not hold. `gaps` follows a box: the sign for a character
// the fonts of the document lack.
const COPY = {
  nl: { top: 'Belangrijkste eerst', contents: 'Inhoud', confidential: 'Vertrouwelijk', page: 'Pagina', cut: 'Ingekort. Het volledige bewijs staat in het interactieve rapport.',
        gaps: 'staat voor een teken dat dit document niet kan tonen. Het interactieve rapport toont het wel.' },
  en: { top: 'Most important first', contents: 'Contents', confidential: 'Confidential', page: 'Page', cut: 'Shortened. The full evidence is in the interactive report.',
        gaps: 'stands for a character this document cannot show. The interactive report shows it.' },
  de: { top: 'Das Wichtigste zuerst', contents: 'Inhalt', confidential: 'Vertraulich', page: 'Seite', cut: 'Gekürzt. Der vollständige Nachweis steht im interaktiven Bericht.',
        gaps: 'steht für ein Zeichen, das dieses Dokument nicht darstellen kann. Der interaktive Bericht zeigt es.' },
  fr: { top: 'Le plus important d’abord', contents: 'Sommaire', confidential: 'Confidentiel', page: 'Page', cut: 'Abrégé. La preuve complète se trouve dans le rapport interactif.',
        gaps: 'remplace un caractère que ce document ne peut pas afficher. Le rapport interactif l’affiche.' },
  es: { top: 'Lo más importante primero', contents: 'Contenido', confidential: 'Confidencial', page: 'Página', cut: 'Abreviado. La prueba completa está en el informe interactivo.',
        gaps: 'sustituye a un carácter que este documento no puede mostrar. El informe interactivo sí lo muestra.' },
  pt: { top: 'O mais importante primeiro', contents: 'Índice', confidential: 'Confidencial', page: 'Página', cut: 'Abreviado. A prova completa está no relatório interativo.',
        gaps: 'substitui um caráter que este documento não consegue mostrar. O relatório interativo mostra-o.' },
  it: { top: 'Prima le cose più importanti', contents: 'Indice', confidential: 'Riservato', page: 'Pagina', cut: 'Abbreviato. La prova completa è nel rapporto interattivo.',
        gaps: 'sostituisce un carattere che questo documento non può mostrare. Il rapporto interattivo lo mostra.' },
};
/** The languages a document can be set in: the ones the embedded fonts can show. */
export const PDF_LANGS = Object.keys(COPY);

// The order of the chapters and how each one starts. A report puts its advice first and the risk
// map after the dossier; a document reads better with the overview and the map together, the proof
// before the plan, and the notes and the advice at the back.
const CHAPTERS = {
  overzicht: { order: 1, fresh: true },
  kaart: { order: 2, fresh: true, lede: 'trim' },
  aanvalsketen: { order: 3, fresh: true },
  plan: { order: 4, fresh: true, lede: 'drop' },
  bevindingen: { order: 5, fresh: true, lede: 'drop' },
  testbewijs: { order: 6, fresh: true },
  dossier: { order: 8, fresh: true },
  meer: { order: 9, fresh: true, lede: 'drop' },
  advies: { order: 10, fresh: true },
};
const OTHER_CHAPTER = { order: 7, fresh: true };

const VERDICT_MARK = { alarm: 'crack', breach: 'alert', watch: 'alert', calm: 'check', clean: 'check' };

// ---------------------------------------------------------------------------------------------
// From markup to text with a style
// ---------------------------------------------------------------------------------------------
const INLINE = new Set(['span', 'strong', 'b', 'em', 'i', 'a', 'code', 'small', 'br', 'button', 'sub', 'sup', 'abbr', 'label', 'kbd', 'samp', 'mark', 'u', 's', 'time', 'wbr', 'q', 'cite', 'var']);
const UNSEEN = new Set(['svg', 'script', 'style', 'noscript', 'template', 'nav', 'input', 'select', 'textarea', 'form', 'iframe', 'img', 'video', 'audio', 'canvas', 'link', 'meta', 'title', 'head', 'summary']);

const NAMED = {
  'var(--muted)': C.muted, 'var(--faint)': C.faint, 'var(--ink)': C.ink, 'var(--ink-2)': C.text, 'var(--accent)': C.blue,
  'var(--accent-ink)': C.blue, 'var(--logo-blue)': C.blue, 'var(--crit-ink)': '#B91C1C', 'var(--ok-ink)': '#047857', 'var(--warn-ink)': '#B45309',
};
// the report's own blues and greys become the document's
const CALM = { '#0056D2': C.blue, '#1D4ED8': C.blue, '#526173': C.muted, '#7A8797': C.faint, '#0F172A': C.ink, '#334155': C.text, '#78350F': C.text };

function colourOf(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (NAMED[raw]) return NAMED[raw];
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})\b/i.exec(raw);
  if (!hex) return '';
  let colour = hex[0].toUpperCase();
  if (colour.length === 4) colour = `#${[...colour.slice(1)].map((ch) => ch + ch).join('')}`;
  return CALM[colour] || colour;
}

const bold = (style) => (style.family === 'body' ? { ...style, family: 'bold', color: style.color === C.text ? C.ink : style.color } : style);

/** A style as the element's own inline style changes it: smaller, bolder, another colour, fixed width. */
function hinted(node, style) {
  if (!node.attrs.style) return style;
  let next = style;
  const font = styleOf(node, 'font');
  if (/mono/i.test(font) || /mono/i.test(styleOf(node, 'font-family'))) next = { ...T.mono, color: T.mono.color };
  const size = parseFloat(styleOf(node, 'font-size')) || parseFloat((/(\d+(?:\.\d+)?)px/.exec(font) || [])[1]) || 0;
  if (size && next.family !== 'mono' && next.family !== 'display') {
    if (size <= 11.5) next = { ...next, size: Math.min(next.size, 7.6) };
    else if (size <= 13.5) next = { ...next, size: Math.min(next.size, T.small.size) };
    else if (size >= 17) next = { ...next, size: Math.max(next.size, T.lead.size) };
  }
  const weight = styleOf(node, 'font-weight') || (/^\s*(\d{3})\b/.exec(font) || [])[1] || '';
  if (Number(weight) >= 600 || weight === 'bold') next = bold(next);
  const colour = colourOf(styleOf(node, 'color'));
  // words the report underlines in a colour of its own: the line carries the colour, the words stay calm
  const under = /underline/.test(styleOf(node, 'text-decoration')) ? colourOf(styleOf(node, 'text-decoration-color')) || colour || next.color : '';
  if (under && under !== colour) next = { ...next, under };
  else if (colour) next = under ? { ...next, color: colour, under } : { ...next, color: colour };
  return next;
}

/** The space between the children of a row on screen, where the markup itself has none: '', a space or a wide one. */
function apartOf(node) {
  if (!node.attrs || !node.attrs.style || !/flex|grid/.test(styleOf(node, 'display'))) return '';
  const gap = parseFloat(styleOf(node, 'gap').split(/\s+/).pop()) || 0;
  return gap >= 12 ? ' \u00a0 ' : gap >= 3 ? ' ' : '';
}

/**
 * The text of an element as pieces with a style: bold, fixed width, links, small labels.
 * @returns {Array<{ text: string, style: object, link?: object, mark?: object }>}
 */
function spansOf(node, style, env) {
  const out = [];
  let glued = true;   // no space wanted before the next piece
  const push = (value, s, extra) => {
    let piece = value.replace(/[ \t\r\n\f]+/g, ' ');
    if (glued) piece = piece.replace(/^ /, '');
    if (!piece) return;
    glued = piece.endsWith(' ');
    out.push({ text: piece, style: s, ...extra });
  };
  const walk = (parent, s, extra) => {
    const apart = apartOf(parent);
    let had = false;
    for (const child of parent.children) {
      if (apart && had && (child.text === undefined || child.text.trim())) push(apart, s, extra);
      if (child.text !== undefined) { push(child.text, s, extra); had = had || Boolean(child.text.trim()); continue; }
      const { tag } = child;
      if (tag === 'br') { out.push({ text: '\n', style: s }); glued = true; continue; }
      if (UNSEEN.has(tag) || env.skip.has(child)) continue;
      had = true;
      let next = hinted(child, s);
      let more = extra;
      if (tag === 'strong' || tag === 'b') next = bold(next);
      else if (tag === 'code' || tag === 'kbd' || tag === 'samp') next = { ...next, family: 'mono', size: next.size * 0.9, tracking: 0 };
      else if (tag === 'small') next = { ...next, family: 'body', size: next.size * 0.84, color: C.muted, tracking: 0 };
      else if (tag === 'a') {
        // A link leads to a place in this document, or nowhere: a report holds words of the tested
        // website, and a document that can send its reader to an address of somebody else's choosing
        // is a risk the interactive report does not have either (its frame cannot leave the page).
        const href = child.attrs.href || '';
        if (href.startsWith('#') && href.length > 1) more = { ...more, link: { anchor: href.slice(1) } };
        if (more.link) next = { ...next, color: C.blue };
      } else if (tag === 'button') {
        const target = child.attrs['data-open'];
        if (!target) continue;   // a button that only works on a screen
        more = { ...more, link: { anchor: `punt-${target}` } };
        next = { ...bold(next), color: C.blue };
      }
      if (hasClass(child, 'chip')) {
        const colours = C.chip[child.attrs['data-sev']] || C.chip.plain;
        next = { ...T.chip, color: colours.ink };
        more = { ...more, mark: { fill: colours.fill, pad: 4, height: 12.5 } };
        if (!glued) push(' ', s, extra);
        push('\u00a0', s, extra);
      }
      if (hasClass(child, 'term') && child.attrs['data-term']) more = { ...more, link: { anchor: `woord-${child.attrs['data-term']}` } };
      // an empty round element is a coloured dot
      if (!child.children.length) {
        const dot = /50%/.test(styleOf(child, 'border-radius')) ? colourOf(styleOf(child, 'background')) : '';
        if (dot) { push('\u2022', { ...s, color: dot }, extra); push(' ', s, extra); }
        continue;
      }
      walk(child, next, more);
      if (hasClass(child, 'chip')) push('\u00a0 ', s, extra);
    }
  };
  walk(node, style, {});
  while (out.length && out[out.length - 1].text !== '\n' && !out[out.length - 1].text.trim()) out.pop();
  if (out.length && out[out.length - 1].text !== '\n') out[out.length - 1] = { ...out[out.length - 1], text: out[out.length - 1].text.replace(/[ \u00a0]+$/, '') };
  return out.filter((span) => span.text);
}

const para = (env, spans, style, options = {}) => {
  const list = typeof spans === 'string' ? (spans.trim() ? [{ text: spans.trim(), style }] : []) : spans;
  if (!list.length) return null;
  return new Para(env.type, list, { lineHeight: leading(style), ...options });
};

/** Evidence as it is set: tabs as spaces, the indent of a line kept, no empty lines at the ends. */
function evidenceText(raw, lines) {
  const cap = lines * 130;
  let value = String(raw).replace(/\r\n?/g, '\n').replace(/\t/g, '  ').replace(/^\n+|\s+$/g, '');
  if (value.length > cap) value = value.slice(0, cap);
  return value.split('\n').map((line) => line.replace(/^ +/, (indent) => '\u00a0'.repeat(Math.min(indent.length, 16)))).join('\n');
}

/** A piece of evidence in a white frame. Returns the block and whether it was shortened. */
function evidenceBlock(env, raw, width, lines) {
  const value = evidenceText(raw, lines);
  if (!value.trim()) return null;
  const block = new Para(env.type, [{ text: value, style: T.mono }], { lineHeight: leading(T.mono), maxLines: lines, more: ' ...' });
  const cut = String(raw).trim().length > value.length || block.wasCut(width - 16);
  return { block: new Box([block], { fill: C.white, line: C.line, radius: 2, pad: [6, 8, 6, 8], whole: true, gapAfter: 4 }), cut, gaps: env.type.lacks(value, T.mono) };
}

// ---------------------------------------------------------------------------------------------
// The general rules: any markup as blocks
// ---------------------------------------------------------------------------------------------
// The colour of a notice on screen is its background. In the document a notice is a white card and
// the colour is a rule at its left; only a blue notice keeps a tint.
const NOTICE = { '#FEF2F2': C.crit, '#FEE2E2': C.crit, '#FFFBEB': '#F59E0B', '#ECFDF5': C.ok };

/** How an element is framed: a coloured rule at the left, a line around it, a tint behind it. */
function frameOf(node) {
  if (!node.attrs.style && !hasClass(node, 'card')) return null;
  const left = /(\d+(?:\.\d+)?)px\s+solid\s+(#[0-9a-f]{3,6}|var\([^)]+\))/i.exec(styleOf(node, 'border-left'));
  let rule = left && Number(left[1]) >= 3 ? colourOf(left[2]) : '';
  const border = /solid/.test(styleOf(node, 'border')) || hasClass(node, 'card');
  const background = colourOf((styleOf(node, 'background') || styleOf(node, 'background-color')).split(/\s+/)[0]);
  if (!rule && NOTICE[background]) rule = NOTICE[background];
  const fill = rule === C.blue && ['#F8FAFC', '#EFF6FF'].includes(background) ? C.tint
    : !rule && ['#F8FAFC', '#F1F5F9'].includes(background) ? C.well : '';
  if (!rule && !border && !fill) return null;
  return {
    rule: rule ? { color: rule, width: 2.5 } : undefined,
    line: fill ? undefined : C.line,
    fill: fill || undefined,
    radius: 2,
    pad: rule ? [10, 14, 10, 16] : [11, 14, 11, 14],
  };
}

/** The height of blocks under each other. */
function heightOf(blocks, width) {
  let total = 0;
  blocks.forEach((block, index) => {
    if (index) total += Math.max(blocks[index - 1].gapAfter, block.gapBefore);
    total += block.measure(width);
  });
  return total;
}

function blocksOf(node, env, base = T.body) {
  const out = [];
  let run = [];
  const flush = () => {
    if (!run.length) return;
    const spans = spansOf({ tag: 'span', attrs: { style: node.attrs?.style || '' }, children: run }, base, env);
    run = [];
    if (spans.length) out.push(new Para(env.type, spans, { lineHeight: leading(base), gapAfter: 6 }));
  };
  for (const child of node.children) {
    if (child.text !== undefined) { if (child.text.trim() || run.length) run.push(child); continue; }
    if (env.skip.has(child) || UNSEEN.has(child.tag)) continue;
    if (INLINE.has(child.tag)) { run.push(child); continue; }
    flush();
    const made = blockFor(child, env, base).filter(Boolean);
    // a line of small print never starts a page on its own: it stays with what it follows
    const small = made.length === 1 && made[0] instanceof Para && (made[0].spans[0]?.style?.size || 9) <= 7.7;
    if (small && out.length && child.tag === 'p') out[out.length - 1].keepNext = true;
    out.push(...made);
  }
  flush();
  return out.filter(Boolean);
}

function heading(node, env, style, options = {}) {
  return para(env, spansOf(node, style, env), style, { keepNext: true, gapBefore: 14, gapAfter: 5, ...options });
}

function listOf(node, env, base) {
  const out = [];
  const numbered = node.tag === 'ol' && !/none/.test(styleOf(node, 'list-style'));
  const items = kids(node).filter((child) => child.tag === 'li');
  items.forEach((item, index) => {
    const structured = item.children.some((child) => child.tag && !INLINE.has(child.tag) && !UNSEEN.has(child.tag));
    if (!structured) {
      const spans = spansOf(item, base, env);
      if (!spans.length) return;
      const marker = numbered ? textMarker(env.type, `${index + 1}.`, { ...base, family: 'bold', color: C.blue }) : dotMarker(C.blue, 1.5, 3);
      out.push(new Para(env.type, spans, { lineHeight: leading(base), indent: numbered ? 16 : 12, marker, gapAfter: 4 }));
      return;
    }
    const blocks = blocksOf(item, env, base);
    if (!blocks.length) return;
    if (out.length) out.push(hairline({ gapBefore: 8, gapAfter: 8 }));
    out.push(new Box(blocks, {}));
  });
  if (out.length) { out[0].gapBefore = Math.max(out[0].gapBefore, 4); out[out.length - 1].gapAfter = 8; }
  return out;
}

function tableOf(node, env, base) {
  const rows = all(node, 'tr');
  if (!rows.length) return [];
  const small = { ...base, size: Math.min(base.size, 8.2) };
  const blocks = rows.map((row) => {
    const cells = kids(row).filter((cell) => cell.tag === 'td' || cell.tag === 'th');
    return new Row(cells.map((cell) => ({
      block: para(env, spansOf(cell, cell.tag === 'th' ? bold(small) : small, env), small) || new Draw(1, () => {}),
    })), { gap: 10, pad: [4, 4], rule: C.line });
  });
  return [new Box(blocks, { gapBefore: 6, gapAfter: 10 })];
}

function blockFor(node, env, base) {
  const special = specialFor(node, env, base);
  if (special) return special;
  switch (node.tag) {
    case 'h1': case 'h2': return [heading(node, env, { ...T.h2, size: 16 }, { gapBefore: 18, gapAfter: 6, balance: true })];
    case 'h3': return [heading(node, env, T.h3)];
    case 'h4': return [heading(node, env, T.h4)];
    case 'h5': case 'h6': return [heading(node, env, T.h5, { gapBefore: 10, gapAfter: 3 })];
    case 'p': {
      const style = hasClass(node, 'eyebrow') ? T.eyebrow : hasClass(node, 'lede') ? T.lede : hinted(node, base);
      return [para(env, spansOf(node, style, env), style, { gapAfter: 6 })];
    }
    case 'ul': case 'ol': return listOf(node, env, base);
    case 'dl': {
      const out = [];
      for (const item of all(node, 'dt').concat(all(node, 'dd')).sort((a, b) => order(node, a) - order(node, b))) {
        out.push(item.tag === 'dt'
          ? para(env, spansOf(item, bold(base), env), bold(base), { keepNext: true, gapBefore: 8, gapAfter: 2 })
          : para(env, spansOf(item, base, env), base, { gapAfter: 4 }));
      }
      return out;
    }
    case 'pre': {
      const made = evidenceBlock(env, rawText(node), env.flow.width - 28, env.evidence.lines);
      if (made?.cut) env.cut = true;
      return made ? [made.block] : [];
    }
    case 'table': return tableOf(node, env, base);
    case 'hr': return [hairline({ gapBefore: 10, gapAfter: 10 })];
    case 'details': {
      const summary = kids(node).find((child) => child.tag === 'summary');
      const title = summary ? para(env, spansOf({ ...summary, tag: 'span' }, T.h4, env), T.h4, { keepNext: true, gapBefore: 12, gapAfter: 4 }) : null;
      return [title, ...blocksOf(node, env, base)];
    }
    default: {
      const inner = hinted(node, base);
      const blocks = blocksOf(node, env, inner);
      if (!blocks.length) return [];
      const frame = frameOf(node);
      if (!frame) return blocks;
      // a frame around frames: only the inner ones are drawn
      if (blocks.filter((block) => block instanceof Box && (block.options.line || block.options.fill || block.options.rule)).length >= 2) return blocks;
      return [new Box(blocks, { ...frame, gapBefore: 10, gapAfter: 10 })];
    }
  }
}

// where a node stands in the document, to put <dt> and <dd> back in their order
function order(root, target) {
  let count = 0;
  let found = -1;
  const walk = (node) => {
    if (found >= 0) return;
    if (node === target) { found = count; return; }
    count += 1;
    (node.children || []).forEach(walk);
  };
  walk(root);
  return found;
}

// ---------------------------------------------------------------------------------------------
// The known parts of a report, each with its own composition
// ---------------------------------------------------------------------------------------------
function specialFor(node, env, base) {
  if (!node.attrs.class) return null;
  const is = (name) => hasClass(node, name);
  if (is('section__head') || is('toolbar') || is('inspector') || is('hero__actions') || is('cta__actions') || is('list__head') || is('skip') || is('btn')) return [];
  if (is('alert')) return alertOf(node, env);
  if (is('stats')) return statsOf(node, env);
  if (is('matrix')) return mapOf(node, env);
  if (is('phases')) return phasesOf(node, env);
  if (is('list') && find(node, 'details.finding')) return findingsOf(node, env);
  if (is('acc')) return topicOf(node, env);
  if (is('note') && node.tag === 'details') return noteOf(node, env);
  if (is('checks') || is('limits')) return checksOf(node, env);
  if (is('glossary')) return glossaryOf(node, env);
  if (is('facts')) return factsOf(node, env);
  if (is('code-wrap')) {
    const made = evidenceBlock(env, rawText(node), env.flow.width - 28, env.evidence.lines);
    if (made?.cut) env.cut = true;
    return made ? [made.block] : [];
  }
  if (is('cta')) return closingOf(node, env);
  if (is('finding__intel')) return [para(env, spansOf(node, { ...T.small, size: 7.8 }, env), T.small, { gapAfter: 6 })];
  return null;
}

// the line that says something needs attention now
function alertOf(node, env) {
  const title = find(node, '.alert__title');
  const body = find(node, '.alert__body') || node;
  const button = find(node, 'button');
  const texts = kids(body).filter((child) => child !== title && child.tag === 'p').map((child) => para(env, spansOf(child, T.body, env), T.body, { gapAfter: 4 }));
  const link = button && button.attrs['data-open']
    ? para(env, [{ text: text(button), style: { ...T.small, family: 'bold', color: C.blue }, link: { anchor: `punt-${button.attrs['data-open']}` } }], T.small, { gapBefore: 6 })
    : null;
  const head = title ? para(env, spansOf(title, { ...T.lead, size: 10.4 }, env), T.lead, { gapAfter: 3, keepNext: true }) : null;
  const blocks = [head, ...texts, link].filter(Boolean);
  if (!blocks.length) return [];
  return [new Box(blocks, { line: C.line, rule: { color: C.crit, width: 2.5 }, radius: 2, pad: [11, 14, 11, 17], gapAfter: 14, whole: true })];
}

function statCards(node) {
  return all(node, '.stat').map((card) => {
    const label = find(card, '.stat__label');
    const value = find(card, '.stat__value');
    if (!value) return null;
    return {
      card,
      label: text(label),
      icon: label ? iconOf(label) : '',
      value: text(value),
      note: text(find(card, '.stat__note')),
      wide: hasClass(card, 'stat--wide'),
      parts: all(card, '.sevbar__legend li').map((item) => {
        const count = find(item, 'b');
        const n = Number(text(count)) || 0;
        return { sev: item.attrs['data-sev'] || 'info', n, label: text(item).replace(/^\d+\s*/, '') };
      }),
    };
  }).filter(Boolean);
}

// the three numbers of the overview
function statsOf(node, env) {
  const cards = statCards(node);
  if (!cards.length) return [];
  const cells = cards.map((card) => {
    const label = para(env, card.label, T.label, { indent: 13, marker: iconMarker(env.icons.get(card.icon), 9, C.blue), gapAfter: 5 });
    const number = para(env, card.value, T.number, { lineHeight: 33 });
    const note = para(env, card.note, T.small, { lineHeight: 11.5 });
    const bar = card.parts.length ? Object.assign(severityBar(env.type, card.parts), { gapBefore: 9 }) : null;
    const top = card.wide && note
      ? new Row([{ block: number, width: env.type.width(card.value, T.number) + 4 }, { block: note, align: 'bottom' }], { gap: 8 })
      : number;
    const under = card.wide ? null : note;
    if (card.wide && note) note.gapAfter = 6;
    return { block: new Box([label, top, under, bar], { fill: C.tint, radius: 2, pad: [12, 14, 13, 14] }), flex: card.wide ? 1.75 : 1 };
  });
  return [new Row(cells, { gap: 10, stretch: true, gapAfter: 14 })];
}

// the risk map
function mapOf(node, env) {
  const labels = (name) => String(node.attrs[name] || '').split('|').map((item) => item.trim());
  const legends = all(node, 'ul.legend').map((list) => kids(list).map((item) => text(item)).filter(Boolean));
  const figure = riskMap(env.type, {
    findings: env.findings.map((finding) => ({ n: finding.n, ease: finding.ease, impact: finding.impact, suspected: finding.status === 'vermoedelijk' })),
    xLabels: labels('data-x-labels'),
    yLabels: labels('data-y-labels'),
    xTitle: text(find(node, '.axis--x')),
    yTitle: text(find(node, '.axis--y')),
    icons: env.icons,
    cellHeight: RULES.mapCell,
  });
  figure.gapAfter = 12;
  const out = [figure];
  if (legends.length) out.push(Object.assign(riskLegend(env.type, legends[0] || [], legends[1] || []), { gapAfter: 14 }));
  return out;
}

// a small explanation that is folded shut on screen
function noteOf(node, env) {
  const summary = kids(node).find((child) => child.tag === 'summary');
  const style = { ...T.small, size: 8 };
  const title = summary ? para(env, text(summary), { ...style, family: 'bold', color: C.ink }, { keepNext: true, gapBefore: 6, gapAfter: 2 }) : null;
  return [title, ...blocksOf(node, env, style)];
}

// the plan: three phases with their tasks
function phasesOf(node, env) {
  const out = [];
  for (const phase of kids(node).filter((child) => child.tag === 'li')) {
    const number = text(find(phase, '.phase__num'));
    const head = find(phase, '.phase__head');
    const title = para(env, text(find(head, 'h3')), T.h3);
    const sub = para(env, text(find(head, 'p')), T.small);
    const badge = new Draw(24, (page, x, y) => {
      page.circle(x + 12, y + 12, 12, { fill: C.blue });
      const style = { family: 'bold', size: 11, color: C.white };
      const line = env.type.fit(number, style, 20);
      env.type.draw(page, line, x + 12 - line.width / 2, y + 16);
    });
    const phaseHead = new Row([{ block: badge, width: 24 }, { block: new Box([title, sub], {}), align: 'middle' }], { gap: 11, keepNext: true });
    const blocks = [phaseHead];
    const tasks = all(phase, '.task');
    tasks.forEach((task) => {
      blocks.push(hairline({ gapBefore: 10, gapAfter: 10, keepNext: true }));
      const titleNode = find(task, '.task__title');
      const letterNode = titleNode ? find(titleNode, '.task__letter') : null;
      if (letterNode) env.skip.add(letterNode);
      const letter = text(letterNode);
      const name = titleNode ? para(env, spansOf(titleNode, { ...T.h4, size: 9.8 }, env), T.h4, { gapAfter: 2 }) : null;
      const body = para(env, spansOf(find(task, '.task__text') || { children: [] }, T.body, env), T.body, { gapAfter: 5 });
      const meta = find(task, '.task__meta');
      let metaLine = null;
      if (meta) {
        const style = { ...T.small, size: 7.8 };
        const spans = [];
        const lead = meta.children.filter((child) => child.text !== undefined).map((child) => child.text).join(' ').replace(/\s+/g, ' ').trim();
        if (lead) spans.push({ text: `${lead} `, style });
        const named = new Set();
        for (const ref of all(meta, 'button')) {
          const target = ref.attrs['data-open'];
          // a finding a task names twice is shown once
          if (!target || named.has(target)) continue;
          named.add(target);
          spans.push({ text: `\u00a0${text(ref)}\u00a0`, style: { ...T.chip, color: C.blue }, mark: { fill: C.tint, pad: 1.5, height: 11.5 }, link: { anchor: `punt-${target}` } });
          spans.push({ text: ' ', style });
        }
        const effort = text(find(meta, '.task__effort'));
        if (effort) spans.push({ text: `${spans.length ? ' \u00b7  ' : ''}${effort}`, style });
        metaLine = para(env, spans, style, { lineHeight: 13 });
      }
      const tag = new Draw(15, (page, x, y) => {
        page.rect(x, y + 0.5, 15, 15, { fill: C.tint, radius: 2 });
        const style = { family: 'bold', size: 8, color: C.blue };
        const line = env.type.fit(letter, style, 14);
        env.type.draw(page, line, x + 7.5 - line.width / 2, y + 11.1);
      });
      blocks.push(letter
        ? new Row([{ block: tag, width: 15 }, { block: new Box([name, body, metaLine], {}) }], { gap: 10 })
        : new Box([name, body, metaLine], {}));
    });
    if (!tasks.length) {
      const rest = blocksOf({ ...phase, children: phase.children.filter((child) => child !== head) }, env, T.small);
      if (rest.length) blocks.push(hairline({ gapBefore: 10, gapAfter: 10, keepNext: true }), ...rest);
    }
    const name = text(find(head, 'h3'));
    if (name) out.push(new Anchor(`fase-${out.length + 1}`, { bookmark: name, level: 1 }));
    out.push(new Box(blocks, { line: C.line, radius: 2, pad: [14, 16, 14, 16], gapAfter: 10, repeat: tasks.length > 1 ? phaseHead : undefined }));
  }
  return out;
}

const INDENT = 38;   // where the text of a finding starts: its number stands in the margin before it

/** What the list of findings says about each one. */
function readFindings(root) {
  return all(root, 'details.finding').map((node, index) => {
    const n = Number(node.attrs['data-n']) || index + 1;
    return {
      node,
      n,
      id: node.attrs.id || `punt-${n}`,
      num: text(find(node, '.finding__num')) || String(n).padStart(2, '0'),
      title: text(find(node, '.finding__title')),
      where: text(find(node, 'code.where')),
      sev: node.attrs['data-sev'] || 'info',
      sevLabel: text(find(find(node, 'summary') || node, '.chip')),
      status: node.attrs['data-status'] || '',
      ease: Number(node.attrs['data-ease']) || 0,
      impact: Number(node.attrs['data-impact']) || 0,
    };
  });
}

/** A finding as one line of a table: number, title and place, severity, page. */
function findingRow(env, finding) {
  const link = { anchor: finding.id };
  const title = para(env, [{ text: finding.title, style: { ...T.body, size: 8.8, color: C.ink }, link }], T.body, { lineHeight: 12.4, maxLines: 2 });
  const where = finding.where ? para(env, finding.where, { ...T.mono, size: 6.6, color: C.muted }, { lineHeight: 9.6, maxLines: 1 }) : null;
  return new Row([
    { block: para(env, [{ text: finding.num, style: { family: 'bold', size: 8.8, color: C.blue }, link }], T.body, { lineHeight: 12.4 }), width: 22 },
    { block: new Box([title, where], {}) },
    { block: chipBlock(env.type, finding.sevLabel || finding.sev, finding.sev), width: 66 },
    { block: para(env, [{ text: String(env.pageOf(finding.id) || ''), style: { family: 'bold', size: 8.8, color: C.ink }, link }], T.body, { lineHeight: 12.4, align: 'right' }) || new Draw(1, () => {}), width: 34 },
  ], { gap: 10, pad: [5, 5], rule: C.line });
}

// the overview names the first findings of the report, with the page each one is on
function prioritiesOf(env) {
  const list = env.findings.slice(0, RULES.priorities);
  if (!list.length) return [];
  return [
    para(env, env.copy.top, T.label, { keepNext: true, gapBefore: 20, gapAfter: 5 }),
    hairline({ color: C.lineStrong, keepNext: true }),
    new Box(list.map((finding) => findingRow(env, finding)), { whole: true }),
  ];
}

function findingsOf(node, env) {
  const here = new Set(all(node, 'details.finding'));
  const list = env.findings.filter((finding) => here.has(finding.node));
  const out = [];
  if (list.length >= RULES.tableFrom) {
    const heads = kids(find(node, '.list__head') || { children: [] }).map((cell) => text(cell));
    const headStyle = T.label;
    const cell = (value, options = {}) => para(env, value || '\u00a0', headStyle, options);
    const header = new Row([
      { block: cell(heads[0] || '#'), width: 22 },
      { block: cell(heads[1]) },
      { block: cell(heads[2]), width: 66 },
      { block: cell(env.copy.page, { align: 'right' }), width: 34 },
    ], { gap: 10, pad: [0, 5], rule: C.lineStrong });
    out.push(new Box([header, ...list.map((finding) => findingRow(env, finding))], { repeat: header, gapAfter: 6 }));
  }
  list.forEach((finding, index) => out.push(...findingOf(finding, env, index === 0 && !out.length)));
  return out;
}

// one finding: number in the margin, the three questions, the meters, the evidence
function findingOf(finding, env, first) {
  const { node } = finding;
  const out = [];
  out.push(hairline({ gapBefore: first ? 0 : 22, gapAfter: 14, keepNext: true, color: C.lineStrong }));
  out.push(new Anchor(finding.id, { bookmark: `${finding.num}  ${finding.title}`, level: 1 }));
  const tag = chipBlock(env.type, finding.sevLabel || finding.sev, finding.sev, { align: 'right', dy: 1.5 });
  const title = para(env, finding.title, T.h3, { balance: false });
  const where = finding.where ? para(env, finding.where, { ...T.mono, size: 7.2, color: C.muted }, { gapBefore: 2.5 }) : null;
  out.push(new Row([
    { block: para(env, finding.num, { family: 'bold', size: 12, color: C.blue }, { lineHeight: leading(T.h3) }), width: INDENT - 10 },
    { block: new Box([title, where], {}) },
    { block: tag, width: tag.natural },
  ], { gap: 10, keepNext: true, gapAfter: 4 }));

  const body = find(node, '.finding__body') || node;
  const intel = find(body, '.finding__intel');
  if (intel) out.push(para(env, spansOf(intel, { ...T.small, size: 7.8 }, env), T.small, { indent: INDENT, gapBefore: 4 }));

  // the three questions
  for (const item of kids(find(body, 'dl.qa') || { children: [] })) {
    const question = find(item, 'dt');
    const answer = find(item, 'dd');
    if (!question || !answer) continue;
    const icon = env.icons.get(iconOf(question));
    out.push(para(env, text(question), T.h4, { indent: INDENT, marker: iconMarker(icon, 10.5, C.blue, INDENT - 17), keepNext: true, gapBefore: 10, gapAfter: 2.5 }));
    out.push(para(env, spansOf(answer, T.body, env), T.body, { indent: INDENT }));
  }

  // how easy, how bad, how sure
  const meta = find(body, '.finding__meta');
  if (meta) {
    const meters = all(meta, '.meter').map((item) => {
      const [label, value] = [kids(item).find((child) => child.tag === 'span'), find(item, 'b')];
      return { block: meter(env.type, text(label), item.attrs['data-value'], text(value)), width: 146 };
    });
    const status = find(meta, '.status');
    const statusIcon = status ? env.icons.get(iconOf(status)) : null;
    const suspected = status && hasClass(status, 'status--suspected');
    const statusBlock = status ? new Draw(25, (page, x, y) => {
      const style = { family: 'bold', size: 8, color: suspected ? C.muted : C.ok };
      drawIcon(page, statusIcon, x, y + 12.2, 9.5, style.color);
      env.type.draw(page, env.type.fit(text(status), style, 140), x + 13, y + 20);
    }) : null;
    const cells = [...meters, statusBlock ? { block: statusBlock } : null].filter(Boolean);
    if (cells.length) out.push(new Box([new Row(cells, { gap: 8 })], { pad: [0, 0, 0, INDENT], gapBefore: 11 }));
    for (const note of kids(meta).filter((child) => child.tag === 'p')) {
      out.push(para(env, spansOf(note, { ...T.small, size: 7.8 }, env), T.small, { indent: INDENT, gapBefore: 5, lineHeight: 11.4 }));
    }
  }

  // the part in plain language starts on a page where it fits whole (a long one: where most of it fits)
  out[0].needs = Math.min(heightOf(out, env.flow.width) + 8, RULES.findingNeeds);

  const tech = find(body, 'details.techbox');
  if (tech) {
    const box = evidenceOf(tech, env);
    if (box) out.push(new Box([box], { pad: [0, 0, 0, INDENT], gapBefore: 12 }));
  }
  // anything else a later version of the report puts in a finding
  const known = new Set([intel, find(body, 'dl.qa'), meta, tech]);
  const rest = blocksOf({ ...body, children: body.children.filter((child) => !known.has(child)) }, env, T.body);
  if (rest.length) out.push(new Box(rest, { pad: [0, 0, 0, INDENT], gapBefore: 8 }));
  return out;
}

// the technical evidence of a finding, in a tinted box
function evidenceOf(tech, env) {
  const summary = kids(tech).find((child) => child.tag === 'summary');
  const inside = find(tech, '.tech') || tech;
  const width = env.flow.width - INDENT - 24;
  const { blocks: most, lines } = env.evidence;
  const parts = kids(inside).filter((child) => child.tag !== 'summary');
  const pieces = parts.filter((part) => find(part, 'pre') && !hasClass(part, 'tech__cols'));
  // more evidence than fits the rule: the first pieces and the last one, which is the proof itself
  const shown = new Set(pieces.length > most ? [...pieces.slice(0, most - 1), pieces[pieces.length - 1]] : pieces);
  let cut = pieces.length > shown.size;
  let gaps = false;
  const blocks = [];
  if (summary) {
    blocks.push(para(env, text(summary), T.label, { indent: 14, marker: iconMarker(env.icons.get('i-code'), 9, C.muted), keepNext: true, gapAfter: 6 }));
  }
  for (const part of parts) {
    if (pieces.includes(part)) {
      if (!shown.has(part)) continue;
      const made = evidenceBlock(env, rawText(find(part, 'pre')), width, lines);
      if (!made) continue;
      if (made.cut) cut = true;
      if (made.gaps) gaps = true;
      const title = find(part, 'h5');
      if (title) blocks.push(para(env, text(title), { ...T.h5, size: 7.6, color: C.muted }, { keepNext: true, gapBefore: 7, gapAfter: 3 }));
      blocks.push(made.block);
    } else if (hasClass(part, 'tech__cols')) {
      const columns = kids(part).map((column) => {
        const title = find(column, 'h5');
        const rest = { ...column, children: column.children.filter((child) => child !== title) };
        return {
          length: text(rest).length,
          blocks: [title ? para(env, text(title), T.h5, { keepNext: true, gapAfter: 2.5 }) : null, ...blocksOf(rest, env, { ...T.body, size: 8.4 })].filter(Boolean),
        };
      }).filter((column) => column.blocks.length);
      if (!columns.length) continue;
      // long texts stand under each other, so they can run on to the next page
      if (columns.some((column) => column.length > RULES.longColumn) || columns.length === 1) {
        columns.forEach((column) => blocks.push(new Box(column.blocks, { gapBefore: 9 })));
      } else {
        blocks.push(new Row(columns.map((column) => ({ block: new Box(column.blocks, {}) })), { gap: 18, gapBefore: 9, keepNext: true }));
      }
    } else if (part.tag === 'p') {
      const style = { ...T.small, size: 7.6 };
      blocks.push(para(env, spansOf(part, style, env), style, { gapBefore: 8, lineHeight: 11, keepNext: true }));
    } else {
      blocks.push(...blockFor(part, env, { ...T.body, size: 8.4 }));
    }
  }
  if (cut) {
    env.cut = true;
    blocks.push(para(env, env.copy.cut, { ...T.tiny, color: C.muted }, { gapBefore: 7 }));
  }
  if (gaps) {
    // what a site answered can hold letters the document has no font for: say what the box means
    const style = { ...T.tiny, color: C.muted };
    blocks.push(para(env, [{ text: '\ufffd', style: { ...style, family: 'mono' } }, { text: ` ${env.copy.gaps}`, style }], style, { gapBefore: cut ? 2 : 7 }));
  }
  const filled = blocks.filter(Boolean);
  if (filled.length) filled[filled.length - 1].keepNext = false;
  return filled.length > (summary ? 1 : 0) ? new Box(filled, { fill: C.well, line: C.line, radius: 2, pad: [11, 12, 11, 12] }) : null;
}

// a topic of the background chapter: folded shut on screen, a small chapter of its own here
function topicOf(node, env) {
  const summary = kids(node).find((child) => child.tag === 'summary');
  const titleNode = summary ? find(summary, '.acc__title') || summary : null;
  const small = titleNode ? find(titleNode, 'small') : null;
  if (small) env.skip.add(small);
  const titleText = titleNode ? text({ ...titleNode, children: titleNode.children.filter((child) => child !== small) }) : '';
  const icon = summary ? env.icons.get(iconOf(summary)) : null;
  const badge = new Draw(22, (page, x, y) => {
    page.rect(x, y, 22, 22, { fill: C.tint, radius: 2 });
    drawIcon(page, icon, x + 5, y + 5, 12, C.blue);
  });
  const title = para(env, titleText, T.h3);
  const sub = small ? para(env, spansOf(small, T.small, env), T.small) : null;
  const out = [];
  if (node.attrs.id) out.push(new Anchor(node.attrs.id, { bookmark: titleText, level: 1, gapBefore: 24 }));
  out.push(new Row([{ block: badge, width: 22 }, { block: new Box([title, sub], {}), align: 'middle' }], { gap: 11, keepNext: true, gapBefore: node.attrs.id ? 0 : 24, gapAfter: 10 }));
  const body = find(node, '.acc__body') || { ...node, children: node.children.filter((child) => child !== summary) };
  const blocks = blocksOf(body, env, T.body);
  if (blocks.length) out.push(new Box(blocks, { pad: [0, 0, 0, 33], gapAfter: 4 }));
  return out;
}

// what went well and what was not tested: a mark, a title, a line of text and what it is based on
function checksOf(node, env) {
  const out = [];
  const good = hasClass(node, 'checks');
  for (const item of kids(node).filter((child) => child.tag === 'li')) {
    const icon = env.icons.get(iconOf(item)) || env.icons.get('i-check');
    const holder = kids(item).find((child) => child.tag === 'div') || item;
    const title = find(holder, 'b');
    const code = find(holder, 'code');
    const rest = { ...holder, children: holder.children.filter((child) => child !== title && child !== code) };
    const marker = iconMarker(icon, 10, good ? C.ok : C.muted, 0);
    const head = title ? para(env, spansOf(title, T.h4, env), T.h4, { indent: 17, marker, keepNext: true, gapBefore: 8, gapAfter: 1.5 }) : null;
    const body = para(env, spansOf(rest, T.body, env), T.body, { indent: 17, marker: head ? null : marker, gapBefore: head ? 0 : 8 });
    const based = code ? para(env, text(code), { ...T.mono, size: 6.8, color: C.muted }, { indent: 17, gapBefore: 2, maxLines: 2, lineHeight: 10 }) : null;
    out.push(head, body, based);
  }
  return out.filter(Boolean);
}

function glossaryOf(node, env) {
  const out = [];
  for (const item of kids(node)) {
    const term = item.tag === 'dt' ? item : find(item, 'dt');
    const meaning = item.tag === 'dd' ? item : find(item, 'dd');
    if (item.attrs.id) out.push(new Anchor(item.attrs.id, {}));
    if (term && item.tag !== 'dd') out.push(para(env, spansOf(term, T.h4, env), T.h4, { keepNext: true, gapBefore: 8, gapAfter: 1.5 }));
    if (meaning && item.tag !== 'dt') out.push(para(env, spansOf(meaning, T.body, env), T.body, {}));
  }
  return out.filter(Boolean);
}

// the details of the scan: a small table
function factsOf(node, env) {
  const rows = [];
  let term = null;
  for (const item of kids(node)) {
    if (item.tag === 'dt') { term = item; continue; }
    if (item.tag !== 'dd') continue;
    rows.push(new Row([
      { block: para(env, term ? text(term) : '\u00a0', T.small, { lineHeight: 12.5 }) || new Draw(1, () => {}), width: 104 },
      { block: para(env, spansOf(item, { ...T.body, size: 8.8, color: C.ink }, env), T.body, { lineHeight: 12.5 }) || new Draw(1, () => {}) },
    ], { gap: 10, pad: [4.5, 4.5], rule: C.line }));
    term = null;
  }
  return rows.length ? [new Box(rows, { gapBefore: 10, gapAfter: 4 })] : [];
}

// the last panel: the next step
function closingOf(node, env) {
  const eyebrow = find(node, '.eyebrow');
  const title = find(node, 'h2');
  const holder = title ? title.parent : node;
  const texts = kids(holder).filter((child) => child.tag === 'p' && child !== eyebrow)
    .map((child) => para(env, spansOf(child, T.body, env), T.body, { gapBefore: 6 }));
  const link = find(node, 'a');
  const target = link && (link.attrs.href || '').startsWith('#') ? link.attrs.href.slice(1) : '';
  const blocks = [
    eyebrow ? para(env, text(eyebrow), T.eyebrow, { gapAfter: 6 }) : null,
    title ? para(env, spansOf(title, { ...T.h2, size: 17 }, env), T.h2, { lineHeight: 21, balance: true }) : null,
    ...texts,
    target && env.flow ? para(env, [{ text: text(link), style: { ...T.small, family: 'bold', color: C.blue }, link: { anchor: target } }], T.small, { gapBefore: 9 }) : null,
  ].filter(Boolean);
  return blocks.length ? [new Box(blocks, { fill: C.tint, rule: { color: C.blue, width: 2.5 }, radius: 2, pad: [16, 18, 17, 21], gapBefore: 26, whole: true, needs: 150 })] : [];
}

// ---------------------------------------------------------------------------------------------
// Chapters, cover, contents and the running heads
// ---------------------------------------------------------------------------------------------
const sentences = (value) => value.split(/(?<=[.!?])\s+/).filter(Boolean);

function chapterOf(section, env) {
  const id = section.attrs.id || '';
  const rule = CHAPTERS[id] || OTHER_CHAPTER;
  if (!id && find(section, '.cta')) {
    return { order: 11, label: '', blocks: blocksOf(find(section, '.wrap') || section, env) };
  }
  const head = find(section, '.section__head');
  const eyebrow = find(head || section, 'p.eyebrow');
  const title = find(head || section, 'h2');
  const lede = head ? find(head, 'p.lede') : null;
  const label = text(eyebrow) || text(title);
  const name = id || `deel-${env.chapterCount += 1}`;
  if (eyebrow) env.skip.add(eyebrow);
  if (title) env.skip.add(title);

  const blocks = [new Anchor(name, { bookmark: label, chapter: label, breakBefore: Boolean(rule.fresh), needs: rule.needs || 0, gapBefore: 30 })];
  if (eyebrow) blocks.push(para(env, text(eyebrow), T.eyebrow, { keepNext: true, gapAfter: 7 }));
  let ledeText = lede && rule.lede !== 'drop' ? text(lede) : '';
  if (ledeText && rule.lede === 'trim') {
    // the last sentence of this one tells how to use the screen
    const parts = sentences(ledeText);
    if (parts.length >= 3) ledeText = parts.slice(0, -1).join(' ');
  }
  if (title) blocks.push(para(env, spansOf(title, T.h2, env), T.h2, { keepNext: true, balance: true, maxWidth: 440, gapAfter: ledeText ? 9 : 18 }));
  if (ledeText) blocks.push(para(env, ledeText, T.lede, { maxWidth: 430, gapAfter: 18, keepNext: true }));

  // a chapter whose whole content sits in one framed box is set without that box
  let body = find(section, '.wrap') || section;
  if (!head && title && title.parent !== body && title.parent !== section) body = title.parent;
  blocks.push(...blocksOf(body, env));
  if (id === 'overzicht') blocks.push(...prioritiesOf(env));
  return { order: rule.order, id: name, label, blocks };
}

function drawCover(doc, env) {
  const { type, facts } = env;
  const page = doc.addPage(SHEET.width, SHEET.height);
  const left = SHEET.left;
  const width = SHEET.width - SHEET.left - SHEET.right;
  drawLogo(page, left, 70, 15);

  const top = 122;
  const height = 344;
  page.rect(left, top, width, height, { fill: C.tint, radius: 2 });
  const [kind, ...rest] = facts.eyebrow.split(/\s+[\u00b7|]\s+/);
  const when = rest.join(' \u00b7 ');
  type.draw(page, type.fit(kind || '', T.eyebrow, width - 60), left + 30, top + 46);

  // the name of the site: as large as fits on one line, else smaller on two
  const room = width - 60;
  let hostStyle = { family: 'display', size: 44, color: C.ink, tracking: -0.022 };
  while (hostStyle.size > 24 && type.width(facts.host, hostStyle) > room) hostStyle = { ...hostStyle, size: hostStyle.size - 2 };
  const hostLines = type.lines([{ text: facts.host, style: hostStyle }], room, { maxLines: 2 });
  let y = top + 46 + 20;
  for (const line of hostLines) {
    y += hostStyle.size * 1.08;
    type.draw(page, line, left + 30, y);
  }
  if (when) type.draw(page, type.fit(when, T.lede, room), left + 30, y + 24);

  const mark = VERDICT_MARK[env.verdict] || 'alert';
  const size = 176;
  drawShield(page, left + width - 34 - (20 * size) / 24, top + height - 30 - (22 * size) / 24, size, mark);

  // the verdict of the report, in its own words
  y = top + height + 50;
  const titleStyle = { family: 'display', size: 25, color: C.ink, tracking: -0.018 };
  for (const line of type.balanced([{ text: facts.verdict.title, style: titleStyle }], 430, { maxLines: 3 })) {
    type.draw(page, line, left, y);
    y += 30;
  }
  y += 2;
  const ledeStyle = { ...T.lede, size: 11.4 };
  for (const line of type.lines([{ text: facts.verdict.lede, style: ledeStyle }], 410, { maxLines: 3 })) {
    type.draw(page, line, left, y);
    y += 16.6;
  }

  // the three numbers of the overview
  const stats = env.stats.slice(0, 3);
  if (stats.length) {
    const rowTop = 676;
    page.line(left, rowTop, left + width, rowTop, { color: C.line, width: 0.6 });
    const column = width / 3;
    stats.forEach((stat, index) => {
      const x = left + index * column;
      type.draw(page, type.fit(stat.label, T.label, column - 16), x, rowTop + 22);
      type.draw(page, type.fit(stat.value, { ...T.number, size: 32 }, column - 16), x - 1, rowTop + 57);
      type.draw(page, type.fit(stat.note, T.small, column - 16), x, rowTop + 73);
    });
  }

  const foot = SHEET.height - 44;
  const small = { ...T.tiny, color: C.muted };
  type.draw(page, type.fit([facts.mode, env.scanId].filter(Boolean).join('  \u00b7  '), small, width - 120), left, foot);
  const secret = type.fit(env.copy.confidential, { ...T.label, size: 6.8 }, 110);
  type.draw(page, secret, left + width - secret.width, foot);
  return page;
}

function contentsOf(chapters, env) {
  const out = [
    new Anchor('inhoud', { breakBefore: true }),
    para(env, env.copy.contents, T.h2, { gapAfter: 20 }),
  ];
  const named = chapters.filter((chapter) => chapter.label);
  named.forEach((chapter) => {
    const link = { anchor: chapter.id };
    const strong = { family: 'bold', size: 10.2, color: C.ink };
    out.push(new Row([
      { block: para(env, [{ text: chapter.label, style: strong, link }], strong, { lineHeight: 14, maxLines: 1 }) },
      { block: para(env, [{ text: String(env.pageOf(chapter.id) || ''), style: strong, link }], strong, { lineHeight: 14, align: 'right' }) || new Draw(1, () => {}), width: 30 },
    ], { gap: 10, pad: [8, 8], rule: C.line }));
    // under a chapter: its parts, and the findings when they are few enough to name
    const style = { ...T.body, size: 8.6 };
    const parts = chapter.id === 'bevindingen'
      ? (env.findings.length > RULES.contentsFindings ? [] : env.findings.map((finding) => ({ id: finding.id, num: finding.num, title: finding.title })))
      : partsOf(chapter.blocks.slice(1));
    if (!parts.length) return;
    parts.forEach((part) => {
      const to = { anchor: part.id };
      out.push(new Row([
        { block: new Draw(1, () => {}), width: 4 },
        part.num ? { block: para(env, [{ text: part.num, style: { family: 'bold', size: 8.2, color: C.blue }, link: to }], style, { lineHeight: 12 }), width: 16 } : null,
        { block: para(env, [{ text: part.title, style, link: to }], style, { lineHeight: 12, maxLines: 1 }) },
        { block: para(env, [{ text: String(env.pageOf(part.id) || ''), style: { ...style, color: C.muted }, link: to }], style, { lineHeight: 12, align: 'right' }) || new Draw(1, () => {}), width: 30 },
      ], { gap: 8, pad: [4, 4] }));
    });
    out.push(hairline({}));
  });
  return out;
}

/** The named parts of a chapter: the places in it that carry a bookmark. */
function partsOf(blocks) {
  const out = [];
  for (const block of blocks) {
    if (block instanceof Anchor && block.options.bookmark) out.push({ id: block.name, title: block.options.bookmark });
    else if (block instanceof Box) out.push(...partsOf(block.children));
  }
  return out;
}

function drawRunningHeads(doc, env, flow) {
  const { type } = env;
  const left = SHEET.left;
  const right = SHEET.width - SHEET.right;
  const total = doc.pages.length;
  const logo = doc.form(120, 16, (sheet) => drawLogo(sheet, 0, 11.5, 9.2));
  doc.pages.forEach((page, index) => {
    if (index === 0) return;   // the cover stands alone
    const number = index + 1;
    page.place(logo, left, 34);
    const chapter = [...flow.chapters].reverse().find((item) => item.page <= number);
    const title = type.fit(chapter ? chapter.title : env.copy.contents, T.label, 220);
    type.draw(page, title, right - title.width, 45);
    page.line(left, 56, right, 56, { color: C.line, width: 0.6 });

    const foot = SHEET.height - 36;
    page.line(left, foot - 14, right, foot - 14, { color: C.line, width: 0.6 });
    const small = { ...T.tiny, color: C.muted };
    type.draw(page, type.fit(`${env.copy.confidential}  \u00b7  ${env.facts.host}`, small, 330), left, foot);
    const count = type.fit(`${number} / ${total}`, { family: 'bold', size: 7.4, color: C.ink }, 80);
    type.draw(page, count, right - count.width, foot);
  });
}

// ---------------------------------------------------------------------------------------------
// The document
// ---------------------------------------------------------------------------------------------
function setDocument(root, facts, fonts, options, known) {
  const lang = facts.lang;
  const copy = COPY[lang] || COPY.en;
  const doc = new PdfDoc({
    title: text(find(root, 'title')) || facts.host,
    author: 'hackmywebsite.ai',
    subject: facts.host,
    lang,
    date: options.date instanceof Date ? options.date : new Date(),
  });
  const type = new Type(doc, fonts, lang);
  const flow = new Flow(doc, SHEET);
  const findings = readFindings(root);
  const evidence = RULES.evidence.find((rule) => findings.length <= rule.upTo);
  const main = find(root, 'main') || find(root, 'body') || root;
  const env = {
    doc, type, flow, facts, copy, lang, findings, evidence,
    icons: symbols(root),
    skip: new Set(),
    pageOf: (name) => (known ? known.get(name) || 0 : 0),
    stats: statCards(find(main, '.stats') || { children: [] }),
    scanId: text(find(find(root, 'footer') || { children: [] }, 'code')),
    verdict: planStory(facts).scenes.find((scene) => scene.id === 'verdict')?.variant || 'watch',
    chapterCount: 0,
    cut: false,
  };

  // a report without findings has an empty map, an empty plan and an empty list: the document leaves them out
  const empty = new Set(findings.length ? [] : ['kaart', 'bevindingen']);
  const sections = all(main, 'section', { nested: false })
    .filter((section) => !empty.has(section.attrs.id) && !(section.attrs.id === 'plan' && !findings.length && !find(section, '.task')));
  const chapters = sections.map((section, index) => ({ ...chapterOf(section, env), index }))
    .sort((a, b) => a.order - b.order || a.index - b.index);

  drawCover(doc, env);
  const withContents = findings.length >= RULES.contentsFrom || chapters.filter((chapter) => chapter.label).length > 6;
  const blocks = [];
  if (withContents) blocks.push(...contentsOf(chapters, env));
  for (const chapter of chapters) blocks.push(...chapter.blocks);
  flow.newPage();
  flow.run(blocks);
  drawRunningHeads(doc, env, flow);
  return { doc, type, flow, env, findings };
}

/**
 * Looks at the document that was set and names what is wrong with it. An empty list means it
 * may be handed out.
 */
export function checkDocument(set) {
  const problems = [];
  const { doc, flow, type, findings } = set;
  if (doc.pages.length > RULES.maxPages) problems.push(`the document has ${doc.pages.length} pages`);
  for (const item of flow.overflow) problems.push(`a block of ${Math.round(item.height)} points does not fit page ${item.page}`);
  for (const finding of findings) {
    if (!flow.places.has(finding.id)) problems.push(`finding ${finding.n} is not in the document`);
  }
  const words = doc.pages.map((page) => page.text.join('\n')).join('\n');
  for (const finding of findings) {
    const start = type.cased(finding.title, {}).split(/\s+/)[0];
    if (start && !words.includes(start)) problems.push(`the title of finding ${finding.n} is not in the document`);
  }
  const shown = words.replace(/\s/g, '').length;
  const missing = [...type.missing.values()].reduce((sum, count) => sum + count, 0);
  if (shown && missing / shown > RULES.maxMissing) problems.push(`${missing} characters cannot be shown by the fonts`);
  return problems;
}

/**
 * Sets a finished report as a PDF.
 * @param {string} html the report as the customer gets it (with or without the intro)
 * @param {Record<string, import('./font.mjs').Font[]>} fonts the families body, bold, display and mono
 * @param {{ date?: Date }} [options]
 * @returns {{ bytes: Uint8Array, pages: number, findings: number, lang: string, host: string, shortened: boolean, missing: string[], text: string[] }}
 */
export function composePdf(html, fonts, options = {}) {
  let facts;
  let source;
  try {
    source = stripStory(String(html));
    facts = factsFromHtml(source);
  } catch (error) {
    throw new PdfError('input', `this is not a report the kit made (${error.message})`);
  }
  if (!PDF_LANGS.includes(facts.lang)) {
    throw new PdfError('unsupported', `a report in "${facts.lang}" cannot be set: the fonts of the document do not have its letters`);
  }
  const root = parse(source.replace(/<script\b[\s\S]*?<\/script>/gi, ''));
  const first = setDocument(root, facts, fonts, options, null);
  let set = setDocument(root, facts, fonts, options, first.flow.places);
  // a page number that grew a digit can move a line; a third run settles it
  if (set.doc.pages.length !== first.doc.pages.length) set = setDocument(root, facts, fonts, options, set.flow.places);
  const problems = checkDocument(set);
  if (problems.length) throw new PdfError(problems.some((problem) => /fonts/.test(problem)) ? 'unsupported' : 'layout', problems.slice(0, 5).join('; '));
  return {
    bytes: set.doc.build(),
    pages: set.doc.pages.length,
    findings: set.findings.length,
    lang: facts.lang,
    host: facts.host,
    shortened: set.env.cut,
    missing: [...set.type.missing.keys()],
    text: set.doc.pages.map((page) => page.text.join('\n')),
  };
}
