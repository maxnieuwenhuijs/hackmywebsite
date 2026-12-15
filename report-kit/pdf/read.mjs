// read.mjs - reads the HTML of a finished report into a small tree the PDF maker can walk.
//
// The report is the kit's own markup, so this is no browser: it knows tags, attributes, text and
// the usual entities, forgives a missing end tag, and leaves scripts and styles out. Everything
// it returns is data. Nothing in a report is ever run or followed.

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const RAW = new Set(['script', 'style', 'textarea', 'title']);
// an open tag of the left kind ends when one of the right kind starts
const ENDS = {
  p: ['p', 'div', 'ul', 'ol', 'dl', 'table', 'section', 'article', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'blockquote', 'details', 'figure', 'header', 'footer'],
  li: ['li'], dt: ['dt', 'dd'], dd: ['dt', 'dd'], tr: ['tr'], td: ['td', 'th', 'tr'], th: ['td', 'th', 'tr'], option: ['option'],
};

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', middot: '\u00b7', bull: '\u2022', hellip: '\u2026',
  rsquo: '\u2019', lsquo: '\u2018', ldquo: '\u201c', rdquo: '\u201d', sbquo: '\u201a', bdquo: '\u201e', laquo: '\u00ab', raquo: '\u00bb',
  ndash: '\u2013', mdash: '\u2014', minus: '\u2212', times: '\u00d7', divide: '\u00f7', plusmn: '\u00b1', deg: '\u00b0',
  rarr: '\u2192', larr: '\u2190', uarr: '\u2191', darr: '\u2193', harr: '\u2194', check: '\u2713',
  euro: '\u20ac', pound: '\u00a3', yen: '\u00a5', cent: '\u00a2', copy: '\u00a9', reg: '\u00ae', trade: '\u2122', sect: '\u00a7', para: '\u00b6',
  eacute: '\u00e9', egrave: '\u00e8', ecirc: '\u00ea', euml: '\u00eb', aacute: '\u00e1', agrave: '\u00e0', acirc: '\u00e2', auml: '\u00e4',
  atilde: '\u00e3', aring: '\u00e5', iacute: '\u00ed', igrave: '\u00ec', icirc: '\u00ee', iuml: '\u00ef', oacute: '\u00f3', ograve: '\u00f2',
  ocirc: '\u00f4', ouml: '\u00f6', otilde: '\u00f5', oslash: '\u00f8', uacute: '\u00fa', ugrave: '\u00f9', ucirc: '\u00fb', uuml: '\u00fc',
  ccedil: '\u00e7', ntilde: '\u00f1', szlig: '\u00df', Eacute: '\u00c9', Egrave: '\u00c8', Aacute: '\u00c1', Agrave: '\u00c0', Auml: '\u00c4',
  Ouml: '\u00d6', Uuml: '\u00dc', Ccedil: '\u00c7', Ntilde: '\u00d1', iexcl: '\u00a1', iquest: '\u00bf', shy: '\u00ad', zwnj: '\u200c', ensp: '\u2002', emsp: '\u2003', thinsp: '\u2009',
};

export const decode = (value) => String(value).replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (match, name) => {
  if (name[0] === '#') {
    const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return Number.isInteger(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : match;
  }
  return Object.hasOwn(ENTITIES, name) ? ENTITIES[name] : match;
});

const ATTR = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

/**
 * @param {string} html
 * @returns {{ tag: string, attrs: Record<string, string>, children: any[], parent: any }} the root, tag "#root".
 *   A piece of text is { text }.
 */
export function parse(html) {
  const source = String(html);
  const root = { tag: '#root', attrs: {}, children: [], parent: null };
  let node = root;
  let at = 0;
  const addText = (raw) => { if (raw) node.children.push({ text: decode(raw), parent: node }); };
  while (at < source.length) {
    const open = source.indexOf('<', at);
    if (open < 0) { addText(source.slice(at)); break; }
    if (open > at) addText(source.slice(at, open));
    if (source.startsWith('<!--', open)) {
      const end = source.indexOf('-->', open + 4);
      at = end < 0 ? source.length : end + 3;
      continue;
    }
    if (source[open + 1] === '!' || source[open + 1] === '?') {
      const end = source.indexOf('>', open);
      at = end < 0 ? source.length : end + 1;
      continue;
    }
    if (source[open + 1] === '/') {
      const end = source.indexOf('>', open);
      const name = source.slice(open + 2, end < 0 ? undefined : end).trim().toLowerCase();
      // close up to the nearest open tag of this name; an end tag without a start is ignored
      for (let up = node; up && up !== root; up = up.parent) {
        if (up.tag === name) { node = up.parent; break; }
      }
      at = end < 0 ? source.length : end + 1;
      continue;
    }
    const match = /^<([a-zA-Z][a-zA-Z0-9:-]*)/.exec(source.slice(open, open + 64));
    if (!match) { addText('<'); at = open + 1; continue; }
    // the end of the tag: a ">" outside a quoted value
    let end = open + match[0].length;
    let quote = '';
    for (; end < source.length; end++) {
      const ch = source[end];
      if (quote) { if (ch === quote) quote = ''; } else if (ch === '"' || ch === "'") quote = ch; else if (ch === '>') break;
    }
    const tag = match[1].toLowerCase();
    const inside = source.slice(open + match[0].length, end);
    const selfClosing = inside.trimEnd().endsWith('/');
    const attrs = {};
    for (const m of inside.matchAll(ATTR)) {
      const name = m[1].toLowerCase();
      if (name === '/' || Object.hasOwn(attrs, name)) continue;
      attrs[name] = decode(m[2] ?? m[3] ?? m[4] ?? '');
    }
    // a tag that ends the one that is open
    for (let up = node; up && up !== root; up = up.parent) {
      const closes = ENDS[up.tag];
      if (closes && closes.includes(tag)) { node = up.parent; break; }
      if (!closes) break;
    }
    const child = { tag, attrs, children: [], parent: node };
    node.children.push(child);
    at = end + 1;
    if (RAW.has(tag)) {
      const close = source.toLowerCase().indexOf(`</${tag}`, at);
      const stop = close < 0 ? source.length : close;
      // what a script or a stylesheet holds is no part of the report a reader sees
      if (tag !== 'script' && tag !== 'style') child.children.push({ text: decode(source.slice(at, stop)), parent: child });
      const after = source.indexOf('>', stop);
      at = after < 0 ? source.length : after + 1;
      continue;
    }
    if (!VOID.has(tag) && !selfClosing) node = child;
  }
  return root;
}

// ------------------------------------------------------------------------ asking the tree

const SELECTOR = /^([a-z][a-z0-9]*)?((?:[.#][\w-]+|\[[\w-]+(?:=[^\]]*)?\])*)$/i;
const PART = /([.#])([\w-]+)|\[([\w-]+)(?:=([^\]]*))?\]/g;
const compiled = new Map();

/**
 * Does a node fit a selector: tag, .class, #id, [attr] and [attr=value], in any mix, and with a
 * space between two of those for "somewhere inside" (".legend li").
 */
export function matches(node, selector) {
  if (!node || !node.tag) return false;
  if (selector.includes(' ')) {
    const parts = selector.trim().split(/\s+/);
    if (!matches(node, parts[parts.length - 1])) return false;
    let up = node.parent;
    for (let i = parts.length - 2; i >= 0; i--) {
      while (up && !matches(up, parts[i])) up = up.parent;
      if (!up) return false;
      up = up.parent;
    }
    return true;
  }
  let test = compiled.get(selector);
  if (!test) {
    const m = SELECTOR.exec(selector);
    if (!m) throw new Error(`read: selector "${selector}" is not supported`);
    const tag = m[1] ? m[1].toLowerCase() : '';
    const checks = [...m[2].matchAll(PART)].map((part) => (part[1] === '.' ? { cls: part[2] }
      : part[1] === '#' ? { id: part[2] }
        : { attr: part[3].toLowerCase(), value: part[4] === undefined ? undefined : part[4].replace(/^["']|["']$/g, '') }));
    test = (n) => (!tag || n.tag === tag) && checks.every((check) => (check.cls ? hasClass(n, check.cls)
      : check.id ? n.attrs.id === check.id
        : Object.hasOwn(n.attrs, check.attr) && (check.value === undefined || n.attrs[check.attr] === check.value)));
    compiled.set(selector, test);
  }
  return test(node);
}

export const hasClass = (node, name) => Boolean(node?.attrs?.class) && node.attrs.class.split(/\s+/).includes(name);

/** The element children of a node. */
export const kids = (node) => (node?.children || []).filter((child) => child.tag);

/** The first node under `node` that fits, in the order of the document. */
export function find(node, selector) {
  for (const child of node?.children || []) {
    if (!child.tag) continue;
    if (matches(child, selector)) return child;
    const deeper = find(child, selector);
    if (deeper) return deeper;
  }
  return null;
}

/** Every node under `node` that fits. With `nested: false` the search does not look inside a node that fits. */
export function all(node, selector, { nested = true } = {}, into = []) {
  for (const child of node?.children || []) {
    if (!child.tag) continue;
    const hit = matches(child, selector);
    if (hit) into.push(child);
    if (!hit || nested) all(child, selector, { nested }, into);
  }
  return into;
}

const SKIP = new Set(['svg', 'script', 'style', 'noscript', 'template']);

/** The text of a node as a reader sees it: one line, single spaces. A <br> is a space. */
export function text(node) {
  if (!node) return '';
  let out = '';
  const walk = (n) => {
    if (n.text !== undefined) { out += n.text; return; }
    if (SKIP.has(n.tag)) return;
    if (n.tag === 'br') { out += ' '; return; }
    n.children.forEach(walk);
  };
  walk(node);
  return out.replace(/\s+/g, ' ').trim();
}

/** The text of a node with its line ends kept: for a <pre>. */
export function rawText(node) {
  if (!node) return '';
  let out = '';
  const walk = (n) => {
    if (n.text !== undefined) { out += n.text; return; }
    if (SKIP.has(n.tag)) return;
    if (n.tag === 'br') { out += '\n'; return; }
    n.children.forEach(walk);
  };
  walk(node);
  return out.replace(/\r\n?/g, '\n');
}

/** One declaration of an inline style: styleOf(node, 'border-left') -> '4px solid #DC2626'. */
export function styleOf(node, property) {
  const style = node?.attrs?.style;
  if (!style) return '';
  for (const part of style.split(';')) {
    const colon = part.indexOf(':');
    if (colon > 0 && part.slice(0, colon).trim().toLowerCase() === property) return part.slice(colon + 1).trim();
  }
  return '';
}

/** The drawings the report defines once and uses by name (<symbol id="i-eye">), as path data per name. */
export function symbols(root) {
  const out = new Map();
  for (const symbol of all(root, 'symbol')) {
    const id = symbol.attrs.id;
    if (!id) continue;
    const paths = [];
    for (const shape of kids(symbol)) {
      const n = (name, fallback = 0) => (Number.isFinite(Number(shape.attrs[name])) ? Number(shape.attrs[name]) : fallback);
      if (shape.tag === 'path' && shape.attrs.d) paths.push(shape.attrs.d);
      else if (shape.tag === 'circle') {
        const [cx, cy, r] = [n('cx'), n('cy'), n('r')];
        if (r > 0) paths.push(`M${cx - r} ${cy}A${r} ${r} 0 1 0 ${cx + r} ${cy}A${r} ${r} 0 1 0 ${cx - r} ${cy}Z`);
      } else if (shape.tag === 'rect') {
        const [x, y, w, h] = [n('x'), n('y'), n('width'), n('height')];
        const r = Math.min(n('rx', n('ry')), w / 2, h / 2);
        if (w > 0 && h > 0) {
          paths.push(r > 0
            ? `M${x + r} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w} ${y + r}V${y + h - r}A${r} ${r} 0 0 1 ${x + w - r} ${y + h}H${x + r}A${r} ${r} 0 0 1 ${x} ${y + h - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`
            : `M${x} ${y}H${x + w}V${y + h}H${x}Z`);
        }
      } else if (shape.tag === 'line') paths.push(`M${n('x1')} ${n('y1')}L${n('x2')} ${n('y2')}`);
    }
    if (paths.length) out.set(id, paths);
  }
  return out;
}

/** The name of the drawing an element shows (<svg><use href="#i-eye"/></svg> -> "i-eye"), or ''. */
export function iconOf(node) {
  const use = find(node, 'use');
  const href = use ? use.attrs.href || use.attrs['xlink:href'] || '' : '';
  return href.startsWith('#') ? href.slice(1) : '';
}
