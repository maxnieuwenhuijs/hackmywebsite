// no-amounts.mjs - keeps amounts out of what the customer reads.
// A report never says what a scan or a package costs: no amounts, no currency, no points, no
// token counts. The internal fields (budgetUsd, spentUsd, extraBudgetUsd, costUsd) stay in the
// JSON files for staff and for the agents; these helpers only clean the text that is printed.
// A sentence that names an amount is dropped whole, so no half sentence is left behind.
// Used by advisor.mjs (before it writes advice.json) and report_kit_build.mjs (old advice files,
// agent notes and the report copy).

const AFTER_WORD = '(?![\\p{L}\\p{N}_])';
const BEFORE_WORD = '(?<![\\p{L}\\p{N}_])';

/** A currency sign, code or word next to a number: $40, € 12,50, 40 EUR, 25 dollar, 40 美元. */
const MONEY = new RegExp([
  '[$€£¥]\\s?\\d',
  '\\d\\s?[$€£¥]',
  `${BEFORE_WORD}(?:usd|eur|gbp)\\s?\\d`,
  `\\d\\s?(?:usd|eur|gbp|dollars?|d[oó]lar(?:es)?|dollari|euros?|cents?)${AFTER_WORD}`,
  '\\d\\s?(?:美元|欧元|元)',
].join('|'), 'iu');

/** Dollars only: the unit of the budget of a run and of every agent's slice. */
const DOLLARS = new RegExp([
  '\\$\\s?\\d',
  '\\d\\s?\\$',
  `${BEFORE_WORD}usd\\s?\\d`,
  `\\d\\s?(?:usd|dollars?|d[oó]lar(?:es)?|dollari|cents?)${AFTER_WORD}`,
  '\\d\\s?美元',
].join('|'), 'iu');

/** A count of model tokens: 12k tokens, 15.000 tokens, prompt tokens. Not "the token of a user". */
const TOKEN_COUNT = new RegExp(
  `(?:\\d[\\d.,]*\\s?[km]${AFTER_WORD}|\\d{1,3}(?:[.,\\s]\\d{3})+|\\d{4,})\\s?(?:input-?|output-?|prompt-?|completion-?)?tokens?${AFTER_WORD}`
  + `|${BEFORE_WORD}(?:input|output|prompt|completion)[-\\s]?tokens?${AFTER_WORD}`,
  'iu',
);

/** The budget of the run, in the languages of the report. */
const BUDGET_WORD = new RegExp(`${BEFORE_WORD}(?:budget|presupuesto|or[cç]amento)|预算`, 'iu');

/** Spending words that turn an amount into a cost. "Spent ten minutes" has no amount and stays. */
const SPEND_WORD = new RegExp(`${BEFORE_WORD}(?:spent|spend|costs?|kosten|uitgegeven|besteed|ausgegeben|gastad[oa]|d[ée]pens[ée]|speso)${AFTER_WORD}`, 'iu');

/** What the scan itself costs, as opposed to a price or an invoice on the tested site. */
const SCAN_COST = new RegExp(
  `${BEFORE_WORD}(?:scan ?(?:costs?|kosten|budget)|(?:kosten|budget) van de (?:scan|run)|(?:cost|budget) of the (?:scan|run)|kosten des scans|co[uû]t du scan|hackmywebsite)|扫描成本`
  + `|${BEFORE_WORD}(?:scan|run)\\s(?:\\p{L}+\\s){0,3}?(?:gekost|kost\\p{L}*|costs?)${AFTER_WORD}`,
  'iu',
);

const SENTENCE_BREAK = /((?<=[.!?])\s+|(?<=[。！？]))/u;

/** The text without the sentences for which `test` is true. Not a string: empty. */
export function dropSentences(value, test) {
  if (typeof value !== 'string') return '';
  if (!test(value)) return value;
  const parts = value.trim().split(SENTENCE_BREAK);
  const kept = [];
  for (let i = 0; i < parts.length; i += 2) {
    if (parts[i] && !test(parts[i])) kept.push(parts[i], parts[i + 1] || '');
  }
  return kept.join('').trim();
}

/** Advice text: no amount and no token count at all. */
export const withoutAmounts = (value) => dropSentences(value, (text) => MONEY.test(text) || TOKEN_COUNT.test(text));

/**
 * An advice title: an amount at the end, in brackets or after a colon or dash, is cut off, so
 * "Rollen testen ($25)" becomes "Rollen testen". Any other amount empties the title.
 */
export function titleWithoutAmount(value) {
  if (typeof value !== 'string') return '';
  const cut = (text, tail) => text.replace(tail, (part) => (MONEY.test(part) ? '' : part)).trim();
  return withoutAmounts(cut(cut(value, /\s*(?:\([^()]*\)|\[[^[\]]*\])\s*$/u), /\s+[-–]\s+[^-–]*$|:\s+[^:]*$/u));
}

/**
 * Agent notes: no dollars, no token count, nothing about the budget and no amount that was spent.
 * An amount in euros on its own stays: an invoice of the tested site can be what the agent found.
 */
export const withoutCostNotes = (value) => dropSentences(value, (text) => DOLLARS.test(text) || TOKEN_COUNT.test(text)
  || BUDGET_WORD.test(text) || (MONEY.test(text) && SPEND_WORD.test(text)));

/**
 * The report copy: no token count and no amount for the scan itself. Other amounts stay, because
 * a price or an invoice of the tested site can be the evidence. The writer never sees the budget.
 */
export const withoutScanCosts = (value) => dropSentences(value, (text) => TOKEN_COUNT.test(text)
  || (MONEY.test(text) && SCAN_COST.test(text)));

/** The headline of the advice block when the advice itself has none without an amount. */
export const PACKAGE_HEADLINE = {
  nl: 'Met een groter pakket dekken we de grootste blinde vlekken af',
  en: 'A larger package would cover the largest blind spots',
  de: 'Mit einem größeren Paket decken wir die größten blinden Flecken ab',
  fr: 'Un forfait plus large couvrirait les plus grands angles morts',
  es: 'Un paquete más amplio cubriría los mayores puntos ciegos',
  pt: 'Um pacote maior cobriria os maiores pontos cegos',
  it: 'Un pacchetto più ampio coprirebbe i maggiori punti ciechi',
  zh: '更大的套餐可以覆盖最大的盲区',
};

/** The title of an advice item that had nothing left without an amount: "Extra stap 2". */
export const EXTRA_STEP = {
  nl: 'Extra stap', en: 'Extra step', de: 'Zusätzlicher Schritt', fr: 'Étape supplémentaire',
  es: 'Paso adicional', pt: 'Passo adicional', it: 'Passo aggiuntivo', zh: '附加步骤',
};
