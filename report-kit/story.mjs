// story.mjs - the scroll intro ("story") that opens every report.
//
// A report starts with a short animated summary and then shows the report itself. This module
// reads the facts from a finished kit report, picks the scenes and their variants from those
// facts (RULES below), and writes one block of markup. The kit's CSS animates that block on
// scroll; its JS only helps browsers without scroll timelines.
//
// The intro says nothing of its own. Every number, title and label is read from the report it
// opens, in that report's language, so the two can never disagree. Only a handful of words that
// a report does not hold ("Skip", "Scroll down") live here, in the eight report languages.
//
//   node report-kit/story.mjs <report.html> [out.html]   add or renew the intro of a kit report

import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

export const STORY_START = '<!-- story:start -->';
export const STORY_END = '<!-- story:end -->';
export const SEVERITIES = ['kritiek', 'hoog', 'middel', 'laag', 'info'];

// ---------------------------------------------------------------------------------------------
// The rules: which scene and which animation a report gets. Change a number here and every
// report follows; planStory() below is the only reader.
// ---------------------------------------------------------------------------------------------
export const RULES = Object.freeze({
  // Tone is the worst severity in the report. Its level (1 calm, 2 firm, 3 strong) follows from
  // how many points have that severity: [from this many it is level 2, from this many level 3].
  level: { kritiek: [1, 2], hoog: [3, 6], middel: [5, 12], laag: [8, 20], schoon: [Infinity, Infinity] },
  // The picture of the verdict per tone. A critical point that is only suspected gets no cracked shield.
  verdict: { kritiek: 'alarm', hoog: 'breach', middel: 'watch', laag: 'calm', schoon: 'clean' },
  // Counting: up to `large` findings one big tile each, up to `small` one small tile each, more than that bars.
  tiles: { large: 12, small: 60 },
  spotlight: 3,     // at most this many findings get a card
  goodShown: 3,     // at most this many repelled attacks are named
  arrows: 6,        // at most this many arrows bounce off the shield
  chainShown: 4,    // at most this many steps of a proven attack are named
  typedHost: 28,    // a longer host name is shown at once instead of typed out
  // How long a scene lasts, in screens of scrolling.
  // The outro is half a screen of its own plus the one screen in which the report slides over the stage.
  weight: { intro: 0.8, count: 1, verdict: 1.15, chain: 1.1, spotlight: 1.2, good: 1, plan: 1.1, outro: 1.5 },
  countExtra: { per: 120, max: 0.5 },   // many findings give the count scene a little more room
});

// The few words a report itself does not hold. `tasks` is the word that follows the number of tasks of a phase.
const COPY = {
  nl: { aria: 'Samenvatting in beeld', skip: 'Sla over', scroll: 'Scroll omlaag', top: 'Belangrijkste eerst', more: (n) => `en nog ${n} in het rapport`, first: 'Eerst', full: 'Nu het hele rapport', tasks: (n) => (n === 1 ? 'klus' : 'klussen'), findings: 'Bevindingen' },
  en: { aria: 'Summary in pictures', skip: 'Skip', scroll: 'Scroll down', top: 'Most important first', more: (n) => `and ${n} more in the report`, first: 'First', full: 'Now the full report', tasks: (n) => (n === 1 ? 'task' : 'tasks'), findings: 'Findings' },
  de: { aria: 'Zusammenfassung in Bildern', skip: 'Überspringen', scroll: 'Nach unten scrollen', top: 'Das Wichtigste zuerst', more: (n) => (n === 1 ? 'und 1 weiterer im Bericht' : `und ${n} weitere im Bericht`), first: 'Zuerst', full: 'Jetzt der ganze Bericht', tasks: (n) => (n === 1 ? 'Aufgabe' : 'Aufgaben'), findings: 'Befunde' },
  fr: { aria: 'Résumé en images', skip: 'Passer', scroll: 'Défilez vers le bas', top: 'Le plus important d’abord', more: (n) => `et ${n} de plus dans le rapport`, first: 'D’abord', full: 'Maintenant, le rapport complet', tasks: (n) => (n < 2 ? 'tâche' : 'tâches'), findings: 'Constats' },
  es: { aria: 'Resumen en imágenes', skip: 'Saltar', scroll: 'Desplázate hacia abajo', top: 'Lo más importante primero', more: (n) => `y ${n} más en el informe`, first: 'Primero', full: 'Ahora, el informe completo', tasks: (n) => (n === 1 ? 'tarea' : 'tareas'), findings: 'Hallazgos' },
  pt: { aria: 'Resumo em imagens', skip: 'Avançar', scroll: 'Deslize para baixo', top: 'O mais importante primeiro', more: (n) => `e mais ${n} no relatório`, first: 'Primeiro', full: 'Agora, o relatório completo', tasks: (n) => (n === 1 ? 'tarefa' : 'tarefas'), findings: 'Constatações' },
  it: { aria: 'Riepilogo in immagini', skip: 'Salta', scroll: 'Scorri verso il basso', top: 'Prima le cose più importanti', more: (n) => (n === 1 ? 'e 1 altro nel rapporto' : `e altri ${n} nel rapporto`), first: 'Per prima cosa', full: 'Ora il rapporto completo', tasks: () => 'attività', findings: 'Risultati' },
  zh: { aria: '图示摘要', skip: '跳过', scroll: '向下滚动', top: '最重要的在前', more: (n) => `报告中还有 ${n} 项`, first: '首先', full: '下面是完整报告', tasks: () => '项任务', findings: '发现' },
};
export const STORY_LANGS = Object.keys(COPY);

export class StoryError extends Error {
  constructor(message) { super(`story: ${message}`); this.name = 'StoryError'; }
}

// ---------------------------------------------------------------------------------------------
// Reading the facts from a finished report
// ---------------------------------------------------------------------------------------------
const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', middot: '·', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”',
  hellip: '…', euro: '€', eacute: 'é', egrave: 'è', ecirc: 'ê', euml: 'ë', iuml: 'ï', ouml: 'ö', uuml: 'ü', auml: 'ä',
  szlig: 'ß', ccedil: 'ç', agrave: 'à', aacute: 'á', oacute: 'ó', iacute: 'í', uacute: 'ú', ntilde: 'ñ', atilde: 'ã', otilde: 'õ',
};
const decode = (value) => String(value).replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (match, name) => {
  if (name[0] === '#') {
    const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
  }
  return Object.hasOwn(ENTITIES, name) ? ENTITIES[name] : match;
});
// The text of a piece of markup, as a reader sees it.
const plain = (html) => decode(String(html ?? '').replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
const esc = (value) => String(value ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
const first = (html, re) => { const m = String(html).match(re); return m ? m[1] : ''; };
const sectionById = (html, id) => first(html, new RegExp(`<section\\b[^>]*\\bid="${id}"[^>]*>([\\s\\S]*?)</section>`));

export function isKitReport(html) {
  return /<section\b[^>]*class="hero"/.test(html) && /<h1\b/.test(html);
}

export function stripStory(html) {
  const from = html.indexOf(STORY_START);
  if (from < 0) return html;
  const to = html.indexOf(STORY_END, from);
  if (to < 0) throw new StoryError('the report has a start marker of the intro without an end marker');
  return html.slice(0, from) + html.slice(to + STORY_END.length).replace(/^\r?\n/, '');
}

// Everything the intro shows, read from the report. Throws when the report contradicts itself,
// so an intro can never show another number than the report under it.
export function factsFromHtml(source) {
  // what a script or a stylesheet holds is no part of the report a reader sees
  const html = stripStory(String(source)).replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '');
  if (!isKitReport(html)) throw new StoryError('this is not a kit report (no hero with a title)');

  const lang = (first(html, /<html\b[^>]*\blang="([a-zA-Z-]+)"/) || 'nl').slice(0, 2).toLowerCase();
  const hero = first(html, /<section\b[^>]*class="hero"[^>]*>([\s\S]*?)<\/section>/);
  const meta = [...first(hero, /<ul class="hero__meta"[^>]*>([\s\S]*?)<\/ul>/).matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/g)].map((m) => plain(m[1])).filter(Boolean);
  const host = meta[0] || plain(first(html, /<span class="brand__site">([\s\S]*?)<\/span>\s*<\/span>/)).replace(/^\/\s*/, '');
  if (!host) throw new StoryError('the report does not name the tested site');

  // findings, in the order of the report
  const starts = [...html.matchAll(/<details class="finding"([^>]*)>/g)];
  const findings = starts.map((m, i) => {
    const end = i + 1 < starts.length ? starts[i + 1].index : html.indexOf('</section>', m.index);
    const chunk = html.slice(m.index, end < 0 ? undefined : end);
    const attr = (name) => first(m[1], new RegExp(`\\bdata-${name}="([^"]*)"`));
    const sev = attr('sev');
    const n = Number(attr('n')) || i + 1;
    if (!SEVERITIES.includes(sev)) throw new StoryError(`finding ${n} has an unknown severity "${sev}"`);
    const rawStatus = attr('status');
    return {
      n,
      sev,
      status: rawStatus === 'bevestigd' ? 'bevestigd' : rawStatus === 'deels_bevestigd' ? 'deels_bevestigd' : 'vermoedelijk',
      title: plain(first(chunk, /<span class="finding__title">([\s\S]*?)<\/span>\s*(?:<code class="where"|<\/span>)/)),
      where: plain(first(chunk, /<code class="where">([\s\S]*?)<\/code>/)),
      sevLabel: plain(first(chunk, /<span class="chip" data-sev="[^"]*">([\s\S]*?)<\/span>/)),
      statusLabel: plain(first(chunk, /<span class="status[^"]*">([\s\S]*?)<\/span>/)),
    };
  });
  const counts = Object.fromEntries(SEVERITIES.map((sev) => [sev, findings.filter((f) => f.sev === sev).length]));

  // the three numbers of the overview, each with the report's own label and note
  const overview = sectionById(html, 'overzicht');
  const stats = {};
  const labels = [...overview.matchAll(/<p class="stat__label">([\s\S]*?)<\/p>/g)];
  labels.forEach((m, i) => {
    const icon = first(m[1], /#i-([a-z-]+)/);
    const rest = overview.slice(m.index + m[0].length, i + 1 < labels.length ? labels[i + 1].index : undefined);
    const value = first(rest, /class="stat__value"[^>]*\bdata-count="(\d+)"/);
    if (icon && value !== '') stats[icon] = { label: plain(m[1]), value: Number(value), note: plain(first(rest, /<p class="stat__note">([\s\S]*?)<\/p>/)) };
  });
  const legend = [...first(overview, /<ul class="sevbar__legend">([\s\S]*?)<\/ul>/).matchAll(/<li data-sev="([a-z]+)"[^>]*>\s*<b>(\d+)<\/b>([\s\S]*?)<\/li>/g)]
    .map((m) => ({ sev: m[1], n: Number(m[2]), label: plain(m[3]) }));

  // the report must agree with itself
  const total = findings.length;
  if (stats['shield-alert'] && stats['shield-alert'].value !== total) {
    throw new StoryError(`the overview counts ${stats['shield-alert'].value} findings, the list has ${total}`);
  }
  if (legend.length) {
    for (const sev of SEVERITIES) {
      const shown = legend.find((item) => item.sev === sev)?.n || 0;
      if (shown !== counts[sev]) throw new StoryError(`the severity bar counts ${shown} "${sev}", the list has ${counts[sev]}`);
    }
  }
  const urgent = counts.kritiek + counts.hoog;
  if (stats.zap && stats.zap.value !== urgent) {
    throw new StoryError(`the overview says ${stats.zap.value} to fix today, the list has ${urgent} critical or high`);
  }

  const copy = COPY[lang] || COPY.en;
  const sevLabels = Object.fromEntries(SEVERITIES.map((sev) => [
    sev,
    legend.find((item) => item.sev === sev)?.label || (findings.find((f) => f.sev === sev)?.sevLabel || sev).toLowerCase(),
  ]));
  const navLabel = (id) => plain(first(html, new RegExp(`<a href="#${id}">([\\s\\S]*?)</a>`)));

  // the plan: three phases, each with its tasks
  const planSection = sectionById(html, 'plan');
  const phases = planSection.split('<li class="card phase">').slice(1).map((chunk) => ({
    title: plain(first(chunk, /<h3\b[^>]*>([\s\S]*?)<\/h3>/)),
    tasks: [...chunk.matchAll(/<p class="task__title">([\s\S]*?)<\/p>/g)]
      .map((m) => plain(m[1].replace(/<span class="task__letter"[^>]*>[\s\S]*?<\/span>/, '')))
      .filter(Boolean),
  })).filter((phase) => phase.title);

  // what went well. The number of the overview decides: with 0 the list only holds a line that says so.
  const listed = [...first(first(html, /<details class="acc" id="goed">([\s\S]*?)<\/details>/), /<ul class="checks">([\s\S]*?)<\/ul>/)
    .matchAll(/<li\b[^>]*>[\s\S]*?<b>([\s\S]*?)<\/b>/g)].map((m) => plain(m[1])).filter(Boolean);
  const repelled = stats['shield-check'];
  const goodItems = repelled && repelled.value === 0 ? [] : listed;
  if (repelled && repelled.value !== goodItems.length) {
    throw new StoryError(`the overview counts ${repelled.value} repelled attacks, the list has ${goodItems.length}`);
  }

  // a proven attack chain, when the report has one
  const chainSection = sectionById(html, 'aanvalsketen');
  const chainSteps = [...chainSection.matchAll(/<span class="chip">([^<]*)<\/span>\s*<strong>([\s\S]*?)<\/strong>/g)]
    .map((m) => ({ label: plain(m[1]), title: plain(m[2]) })).filter((step) => step.title);

  const incomplete = plain(first(overview, /<div\b[^>]*data-notice="coverage"[^>]*>\s*<b>([\s\S]*?)<\/b>/)
    || first(overview, /<div style="border:1px solid #F59E0B;background:#FFFBEB[^"]*">\s*<b>([\s\S]*?)<\/b>/)).replace(/\.$/, '');

  return {
    lang,
    host,
    eyebrow: plain(first(hero, /<p class="eyebrow"[^>]*>([\s\S]*?)<\/p>/)),
    mode: meta[1] || '',
    brand: {
      mark: first(html, /(<svg class="brand__mark"[\s\S]*?<\/svg>)/),
      name: first(html, /(<span class="brand__name">[\s\S]*?<\/span>\s*<\/span>)/),
    },
    verdict: {
      title: plain(first(hero, /<h1\b[^>]*>([\s\S]*?)<\/h1>/)),
      lede: plain(first(hero, /<p class="hero__lede"[^>]*>([\s\S]*?)<\/p>/)),
    },
    findings,
    counts,
    sevLabels,
    findingsLabel: stats['shield-alert']?.label || navLabel('bevindingen') || copy.findings,
    today: stats.zap && urgent > 0 ? { label: stats.zap.label, value: urgent } : null,
    good: goodItems.length
      ? { value: goodItems.length, note: repelled?.note || repelled?.label || '', items: goodItems }
      : null,
    plan: { label: plain(first(planSection, /<p class="eyebrow">([\s\S]*?)<\/p>/)) || navLabel('plan'), phases },
    chain: chainSteps.length
      ? { eyebrow: plain(first(chainSection, /<p class="eyebrow">([\s\S]*?)<\/p>/)), title: plain(first(chainSection, /<h2\b[^>]*>([\s\S]*?)<\/h2>/)), steps: chainSteps }
      : null,
    incomplete: incomplete || '',
  };
}

// ---------------------------------------------------------------------------------------------
// The rule engine: facts in, scenes with their variants and their share of the scroll out
// ---------------------------------------------------------------------------------------------
const round = (value, digits = 4) => Number(Number(value).toFixed(digits));

export function planStory(facts) {
  const { counts } = facts;
  const total = facts.findings.length;
  const worst = SEVERITIES.find((sev) => counts[sev] > 0) || null;
  // points that are only "info" are no reason for alarm: they get the calm tone of "laag"
  const tone = !worst ? 'schoon' : worst === 'info' ? 'laag' : worst;
  const toneCount = tone === 'schoon' ? 0 : tone === 'laag' ? counts.laag + counts.info : counts[tone];
  const [second, third] = RULES.level[tone];
  const level = toneCount >= third ? 3 : toneCount >= second ? 2 : 1;

  const confirmedCritical = facts.findings.some((f) => f.sev === 'kritiek' && f.status !== 'vermoedelijk');
  const verdict = tone === 'kritiek' && !confirmedCritical ? 'breach' : RULES.verdict[tone];

  const scenes = [{ id: 'intro', variant: facts.host.length > RULES.typedHost ? 'plain' : 'typed' }];
  scenes.push({ id: 'count', variant: total === 0 ? 'zero' : total <= RULES.tiles.large ? 'tiles-lg' : total <= RULES.tiles.small ? 'tiles-sm' : 'bars' });
  scenes.push({ id: 'verdict', variant: verdict });
  if (facts.chain) scenes.push({ id: 'chain', variant: 'steps' });
  if (total > 0) scenes.push({ id: 'spotlight', variant: ['solo', 'duo', 'trio'][Math.min(total, RULES.spotlight) - 1] || 'trio' });
  if (facts.good) scenes.push({ id: 'good', variant: 'guard' });
  if (facts.plan.phases.some((phase) => phase.tasks.length)) scenes.push({ id: 'plan', variant: 'phases' });
  scenes.push({ id: 'outro', variant: 'rise' });

  const weightOf = (scene) => RULES.weight[scene.id] + (scene.id === 'count' ? Math.min(RULES.countExtra.max, total / RULES.countExtra.per) : 0);
  const sum = scenes.reduce((all, scene) => all + weightOf(scene), 0);
  let at = 0;
  for (const scene of scenes) {
    const share = weightOf(scene) / sum;
    scene.s0 = round(at);
    scene.s1 = round(at + share);
    scene.gain = round(1 / share, 3);
    scene.weight = round(weightOf(scene), 2);
    at += share;
  }
  scenes[scenes.length - 1].s1 = 1;
  // one screen for the stage itself, plus the scrolling of every scene; `cover` is where the report starts to slide over it
  return { tone, level, scenes, len: round(1 + sum, 2), cover: round(1 - 1 / sum), coverGain: round(sum, 3) };
}

// ---------------------------------------------------------------------------------------------
// Writing the block
// ---------------------------------------------------------------------------------------------
const SHIELD = 'M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z';
const MARKS = {
  alert: '<path class="story__mark" pathLength="1" d="M12 8v4.4"/><path class="story__mark story__mark--dot" pathLength="1" d="M12 15.9h.01"/>',
  check: '<path class="story__mark" pathLength="1" d="m8.8 12.2 2.2 2.2 4.4-4.6"/>',
  crack: '<path class="story__mark story__mark--crack" pathLength="1" d="M12.5 2.6 10.7 7.7l2.8 2.5-2.3 3.9 2 2.4-1.5 4.9"/>',
};
const VERDICT_MARK = { alarm: 'crack', breach: 'alert', watch: 'alert', calm: 'check', clean: 'check' };
const ICON = {
  arrow: '<svg class="story__icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>',
  down: '<svg class="story__icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14"/><path d="m5 12 7 7 7-7"/></svg>',
  chev: '<svg class="story__icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>',
  zap: '<svg class="story__icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/></svg>',
  check: '<svg class="story__icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>',
  help: '<svg class="story__icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.6 9.2a2.5 2.5 0 0 1 4.8.9c0 1.7-2.4 2.1-2.4 3.7"/><path d="M12 17h.01"/></svg>',
};

// The window of one element inside its scene: it moves in between `from` and `to` (0 to 1).
const win = (from, to) => `--a:${round(from, 3)};--g:${round(1 / (to - from), 3)}`;

// The same host always gets the same radar: a small seeded generator, no Math.random.
function seeded(text) {
  let h = 2166136261;
  for (const ch of String(text)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); }
  return () => {
    h += 0x6d2b79f5;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shieldSvg(mark) {
  return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path class="story__shield-fill" d="${SHIELD}"/><path class="story__shield-line" pathLength="1" d="${SHIELD}"/>${MARKS[mark]}</svg>`;
}

// A pleasant block of tiles: about twice as wide as high on a wide screen, about square on a phone.
function gridFor(count) {
  const wide = Math.max(1, Math.min(count, Math.ceil(Math.sqrt(count * 2.6))));
  const narrow = Math.max(1, Math.min(count, Math.ceil(Math.sqrt(count * 1.15))));
  return { cols: wide, rows: Math.ceil(count / wide), colsNarrow: narrow, rowsNarrow: Math.ceil(count / narrow) };
}

function sceneIntro(facts, scene) {
  const rand = seeded(facts.host);
  const blips = Array.from({ length: 7 }, () => {
    const angle = rand() * 360;
    const radius = 14 + rand() * 32;   // percent of the radar, from its centre
    const x = 50 + Math.cos((angle - 90) * Math.PI / 180) * radius;
    const y = 50 + Math.sin((angle - 90) * Math.PI / 180) * radius;
    return `<b style="--x:${round(x, 1)}%;--y:${round(y, 1)}%;--d:${round(angle / 360, 3)}"></b>`;
  }).join('');
  const chars = [...facts.host].length;
  // "Report · date": on a phone each part gets its own line
  const eyebrow = facts.eyebrow.split(' · ').map((part) => `<span>${esc(part)}</span>`).join('<i> · </i>');
  return `    <div class="story__scene" data-scene="intro" data-variant="${scene.variant}" style="--s0:${scene.s0};--sk:${scene.gain}">
      <div class="story__radar" aria-hidden="true"><span></span><span></span><span></span><i></i>${blips}</div>
      <div class="story__copy" style="--chars:${chars};--fit:${round(1 / ((chars + 2) * 0.62), 4)}">
        ${facts.eyebrow ? `<p class="story__eyebrow">${eyebrow}</p>` : ''}
        <p class="story__host"><svg class="story__prompt" viewBox="0 0 14 24" aria-hidden="true"><path d="m3 5 8 7-8 7"/></svg><span class="story__typed"><span class="story__typed-text">${esc(facts.host)}</span><i class="story__caret" aria-hidden="true"></i></span></p>
        ${facts.mode ? `<p class="story__mode">${esc(facts.mode)}</p>` : ''}
      </div>
    </div>`;
}

function sceneCount(facts, scene) {
  const total = facts.findings.length;
  const present = SEVERITIES.filter((sev) => facts.counts[sev] > 0);
  const legend = present.length
    ? `
      <ul class="story__legend">
        ${present.map((sev, i) => `<li data-sev="${sev}" data-in style="${win(0.5 + i * 0.03, 0.62 + i * 0.03)}"><b>${facts.counts[sev]}</b> ${esc(facts.sevLabels[sev])}</li>`).join('\n        ')}
      </ul>`
    : '';
  let picture = '';
  if (scene.variant === 'tiles-lg' || scene.variant === 'tiles-sm') {
    // worst first, so the colours stand together
    const order = [...facts.findings].sort((a, b) => SEVERITIES.indexOf(a.sev) - SEVERITIES.indexOf(b.sev));
    const grid = gridFor(total);
    picture = `
      <div class="story__tiles" aria-hidden="true" style="--m:${total};--cols-w:${grid.cols};--rows-w:${grid.rows};--cols-n:${grid.colsNarrow};--rows-n:${grid.rowsNarrow}">${order.map((f, j) => `<i data-sev="${f.sev}" style="--j:${j}"></i>`).join('')}</div>`;
  } else if (scene.variant === 'bars') {
    picture = `
      <div class="story__bars" aria-hidden="true" data-in="none" style="${win(0.16, 0.56)}">${present.map((sev) => `<i data-sev="${sev}" style="--v:${facts.counts[sev]}"></i>`).join('')}</div>`;
  }
  return `    <div class="story__scene" data-scene="count" data-variant="${scene.variant}" style="--s0:${scene.s0};--sk:${scene.gain}">
      <div class="story__copy">
        <p class="story__num" data-in="scale" style="${win(0.04, 0.24)}"><span data-story-count="${total}">${total}</span></p>
        <p class="story__label" data-in style="${win(0.1, 0.3)}">${esc(facts.findingsLabel)}</p>
      </div>${picture}${legend}
      ${facts.incomplete ? `<p class="story__note" data-in style="${win(0.62, 0.74)}">${esc(facts.incomplete)}</p>` : ''}
    </div>`;
}

function sceneVerdict(facts, scene, { plan }) {
  const variant = scene.variant;
  const rings = variant === 'alarm' ? 3 : variant === 'breach' ? plan.level : variant === 'watch' && plan.level === 3 ? 1 : 0;
  const extra = variant === 'clean' ? '<span class="story__rays"></span>' : Array.from({ length: rings }, (_, j) => `<span class="story__ring" style="--j:${j}"></span>`).join('');
  return `    <div class="story__scene" data-scene="verdict" data-variant="${variant}" style="--s0:${scene.s0};--sk:${scene.gain}">
      <div class="story__shield" aria-hidden="true" data-in="none" style="${win(0.06, 0.34)}">${extra}${shieldSvg(VERDICT_MARK[variant])}</div>
      <div class="story__copy">
        <p class="story__title" data-in style="${win(0.16, 0.38)}">${esc(facts.verdict.title)}</p>
        ${facts.verdict.lede ? `<p class="story__lede" data-in style="${win(0.24, 0.46)}">${esc(facts.verdict.lede)}</p>` : ''}
        ${facts.today ? `<p class="story__chip" data-in style="${win(0.34, 0.54)}">${ICON.zap}<span>${esc(facts.today.label)}</span><b>${facts.today.value}</b></p>` : ''}
      </div>
    </div>`;
}

function sceneChain(facts, scene, { copy }) {
  const shown = facts.chain.steps.slice(0, RULES.chainShown);
  const rest = facts.chain.steps.length - shown.length;
  const span = 0.42 / shown.length;
  return `    <div class="story__scene" data-scene="chain" data-variant="${scene.variant}" style="--s0:${scene.s0};--sk:${scene.gain}">
      <div class="story__copy">
        ${facts.chain.eyebrow ? `<p class="story__eyebrow" data-in style="${win(0.04, 0.2)}">${esc(facts.chain.eyebrow)}</p>` : ''}
        ${facts.chain.title ? `<p class="story__title story__title--sm" data-in style="${win(0.08, 0.26)}">${esc(facts.chain.title)}</p>` : ''}
      </div>
      <ol class="story__chain">
        ${shown.map((step, i) => `<li data-in="left" style="${win(0.2 + i * span, 0.2 + (i + 1) * span)}"><span class="story__node" aria-hidden="true">${i + 1}</span><span class="story__step">${step.label ? `<em>${esc(step.label)}</em>` : ''}<b>${esc(step.title)}</b></span></li>`).join('\n        ')}
      </ol>
      ${rest > 0 ? `<p class="story__more" data-in style="${win(0.64, 0.76)}">${esc(copy.more(rest))}</p>` : ''}
    </div>`;
}

function sceneSpotlight(facts, scene, { copy }) {
  const shown = facts.findings.slice(0, RULES.spotlight);
  const rest = facts.findings.length - shown.length;
  const tilt = [-2, 1.5, -1];
  return `    <div class="story__scene" data-scene="spotlight" data-variant="${scene.variant}" style="--s0:${scene.s0};--sk:${scene.gain}">
      <p class="story__eyebrow" data-in style="${win(0.04, 0.18)}">${esc(copy.top)}</p>
      <ul class="story__cards" data-n="${shown.length}">
        ${shown.map((f, i) => `<li class="story__card" data-sev="${f.sev}" data-in="card" style="${win(0.1 + i * 0.13, 0.3 + i * 0.13)};--tilt:${tilt[i % tilt.length]}deg">
          <span class="story__card-num" aria-hidden="true">${String(f.n).padStart(2, '0')}</span>
          <b class="story__card-title">${esc(f.title)}</b>
          ${f.where ? `<code class="story__card-where">${esc(f.where)}</code>` : ''}
          <span class="story__badges"><span class="story__sev">${esc(f.sevLabel || facts.sevLabels[f.sev])}</span>${f.statusLabel ? `<span class="story__status" data-status="${f.status}">${f.status === 'bevestigd' ? ICON.check : ICON.help}${esc(f.statusLabel)}</span>` : ''}</span>
        </li>`).join('\n        ')}
      </ul>
      ${rest > 0 ? `<p class="story__more" data-in style="${win(0.58, 0.7)}">${esc(copy.more(rest))}</p>` : ''}
    </div>`;
}

function sceneGood(facts, scene, { copy }) {
  const shown = facts.good.items.slice(0, RULES.goodShown);
  const rest = facts.good.items.length - shown.length;
  const arrows = Math.min(facts.good.value, RULES.arrows);
  const angles = [-156, -24, 148, 32, -92, 96];
  const span = 0.4 / arrows;
  const shots = Array.from({ length: arrows }, (_, i) => {
    const from = 0.1 + i * span;
    const to = from + Math.max(span, 0.12);
    return `<i style="--ang:${angles[i]}deg;${win(from, to)}"></i><b style="--ang:${angles[i]}deg;${win(to - 0.01, to + 0.1)}"></b>`;
  }).join('');
  return `    <div class="story__scene" data-scene="good" data-variant="${scene.variant}" style="--s0:${scene.s0};--sk:${scene.gain}">
      <div class="story__guard" aria-hidden="true" data-in="none" style="${win(0.02, 0.2)}">${shieldSvg('check')}${shots}</div>
      <div class="story__copy">
        <p class="story__num story__num--sm" data-in="scale" style="${win(0.06, 0.24)}"><span data-story-count="${facts.good.value}">${facts.good.value}</span></p>
        ${facts.good.note ? `<p class="story__label" data-in style="${win(0.1, 0.28)}">${esc(facts.good.note)}</p>` : ''}
        <ul class="story__checks">
          ${shown.map((title, i) => `<li data-in style="${win(0.3 + i * 0.08, 0.44 + i * 0.08)}">${ICON.check}<span>${esc(title)}</span></li>`).join('\n          ')}
        </ul>
        ${rest > 0 ? `<p class="story__more" data-in style="${win(0.6, 0.72)}">${esc(copy.more(rest))}</p>` : ''}
      </div>
    </div>`;
}

function scenePlan(facts, scene, { copy }) {
  const phases = facts.plan.phases;
  const most = Math.max(1, ...phases.map((phase) => phase.tasks.length));
  const firstTask = phases.find((phase) => phase.tasks.length)?.tasks[0] || '';
  return `    <div class="story__scene" data-scene="plan" data-variant="${scene.variant}" style="--s0:${scene.s0};--sk:${scene.gain}">
      ${facts.plan.label ? `<p class="story__eyebrow" data-in style="${win(0.04, 0.18)}">${esc(facts.plan.label)}</p>` : ''}
      <ol class="story__phases">
        ${phases.map((phase, i) => `<li data-in style="${win(0.1 + i * 0.1, 0.3 + i * 0.1)};--v:${round(phase.tasks.length / most, 3)}">
          <span class="story__phase-num" aria-hidden="true">${i + 1}</span>
          <b>${esc(phase.title)}</b>
          <span class="story__phase-count"><strong data-story-count="${phase.tasks.length}">${phase.tasks.length}</strong><em>${esc(copy.tasks(phase.tasks.length))}</em></span>
          <span class="story__phase-bar" aria-hidden="true"><i></i></span>
        </li>`).join('\n        ')}
      </ol>
      ${firstTask ? `<p class="story__first" data-in style="${win(0.5, 0.66)}"><span>${esc(copy.first)}</span><b>${esc(firstTask)}</b></p>` : ''}
    </div>`;
}

function sceneOutro(facts, scene, { copy }) {
  return `    <div class="story__scene" data-scene="outro" data-variant="${scene.variant}" style="--s0:${scene.s0};--sk:${scene.gain}">
      <div class="story__copy">
        <p class="story__title" data-in style="${win(0.04, 0.2)}">${esc(copy.full)}</p>
        <p class="story__down" aria-hidden="true" data-in style="${win(0.1, 0.26)}">${ICON.down}</p>
      </div>
    </div>`;
}

const SCENES = { intro: sceneIntro, count: sceneCount, verdict: sceneVerdict, chain: sceneChain, spotlight: sceneSpotlight, good: sceneGood, plan: scenePlan, outro: sceneOutro };

export function renderStory(facts, plan = planStory(facts)) {
  const copy = COPY[facts.lang] || COPY.en;
  const brand = facts.brand?.mark && facts.brand?.name ? `${facts.brand.mark}${facts.brand.name}` : '<span class="brand__name">hackmywebsite<span class="brand__ai">.ai</span></span>';
  return `<section class="story" data-story data-tone="${plan.tone}" data-level="${plan.level}" aria-label="${esc(copy.aria)}" style="--len:${plan.len};--c0:${plan.cover};--ck:${plan.coverGain}">
  <div class="story__stage">
    <div class="story__segs" aria-hidden="true">${plan.scenes.map((scene) => `<i style="--s0:${scene.s0};--sk:${scene.gain};--w:${scene.weight}"></i>`).join('')}</div>
    <div class="story__bar">
      <span class="story__brand">${brand}</span>
      <a class="story__skip" href="#top">${esc(copy.skip)}${ICON.arrow}</a>
    </div>
${plan.scenes.map((scene) => SCENES[scene.id](facts, scene, { plan, copy })).join('\n')}
    <p class="story__hint" aria-hidden="true">${esc(copy.scroll)}${ICON.chev}</p>
  </div>
</section>`;
}

// What the caller already knows about the report. A difference means the intro would tell
// another story than the report, so nothing is written.
function checkExpected(facts, expect) {
  if (!expect) return;
  if (Number.isInteger(expect.total) && expect.total !== facts.findings.length) {
    throw new StoryError(`expected ${expect.total} findings, read ${facts.findings.length} from the report`);
  }
  for (const sev of SEVERITIES) {
    const want = expect.counts?.[sev];
    if (Number.isInteger(want) && want !== facts.counts[sev]) throw new StoryError(`expected ${want} "${sev}", read ${facts.counts[sev]} from the report`);
  }
}

// Adds the intro to a kit report, or renews the one it has. Any other page comes back untouched.
export function withStory(source, options = {}) {
  const html = String(source);
  if (!isKitReport(html)) return html;
  const bare = stripStory(html);
  const facts = factsFromHtml(bare);
  checkExpected(facts, options.expect);
  // the block takes the line endings of the page it goes into
  const eol = bare.includes('\r\n') ? '\r\n' : '\n';
  const block = `${STORY_START}\n${renderStory(facts)}\n${STORY_END}\n`.replace(/\n/g, eol);
  const topbar = bare.search(/<header class="topbar"/);
  const at = topbar >= 0 ? topbar : bare.search(/<section\b[^>]*class="hero"/);
  return bare.slice(0, at) + block + bare.slice(at);
}

export function hasStory(html) {
  return String(html).includes(STORY_START);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [source, target] = process.argv.slice(2);
  if (!source) {
    console.error('usage: node report-kit/story.mjs <report.html> [out.html]');
    process.exit(1);
  }
  const html = fs.readFileSync(source, 'utf8');
  if (!isKitReport(html)) {
    console.error('story: this is not a kit report, nothing written');
    process.exit(1);
  }
  const out = withStory(html);
  fs.writeFileSync(target || source, out, 'utf8');
  const plan = planStory(factsFromHtml(out));
  console.log(JSON.stringify({ file: target || source, tone: plan.tone, level: plan.level, scenes: plan.scenes.map((scene) => `${scene.id}:${scene.variant}`) }, null, 2));
}
