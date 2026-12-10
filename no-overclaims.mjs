// no-overclaims.mjs - sentences that say more than was shown.
// The copy audit (verify_claims.mjs --copy) refuses a whole report when a point that is not confirmed says what
// somebody gets, without a word of doubt. So report_ai.mjs puts that word in before the audit reads the text: one
// sentence of the writer must not cost the customer the report. The patterns know Dutch and English.

const CLAIMS = [
  /(?:^|[\s.;:!?])(?:de\s+)?(?:zoekactie|zoekopdracht|endpoint|api|website|server|service)\s+(?:werkt|geeft|levert|toont|retourneert|returns?|gives?|provides?|exposes?|reveals?)\b[^.]{0,120}\b(?:bon|bonnen|receipt|pdf|gegevens|data|persoonsgegevens|klantgegevens|address|invoice|token|sessie|session)\b/i,
  /\b(?:je|u|iedereen|everyone|anyone|an attacker)\s+(?:kan|kunt|kunnen|can|could|may)\s+(?:\w+\s+){0,3}(?:inzien|opvragen|ophalen|downloaden|read|retrieve|download|access)\b[^.]{0,100}\b(?:bon|bonnen|receipt|pdf|gegevens|data|persoonsgegevens|klantgegevens|invoice|token|sessie|session|address)\b/i,
  /\b(?:een aanvaller|aanvallers|an attacker|attackers)\b[^.]{0,40}\b(?:leest|krijgt|ziet|kan|kunt|kunnen|reads|gets|sees|can)\b[^.]{0,90}\b(?:bon|bonnen|receipt|pdf|gegevens|data|persoonsgegevens|klantgegevens|invoice|token|sessie|session|address|adres)\b/i,
  /\b(?:bonnen|receipts?|gegevens|data)\b[^.]{0,40}\b(?:worden|wordt|are|is)\b[^.]{0,40}\b(?:gelezen|opgevraagd|gedownload|read|retrieved|downloaded)\b/i,
  /\b(?:levert|geeft|retourneert|returns?|delivers?|provides?)\s+(?:een\s+|a\s+)?(?:downloadbare\s+|downloadable\s+)?(?:bon|receipt)\b/i,
];
const NEGATION = /\b(?:geen|niet|nooit|zonder|nergens|not|never|no|cannot|can't|without)\b/i;
// "kan" / "could" alone is not a hedge: an unproven "je kan de bon inzien" is still a
// result claim. Only an explicit uncertainty marker excuses an affirmative sentence.
const DOUBT = /\b(?:mogelijk|vermoedelijk|waarschijnlijk|niet aangetoond|niet bewezen|nog niet|onduidelijk|vermoed|zou|zouden|may|might|possibly|perhaps|suspected|not proven|not demonstrated|likely|unclear|kann|könnte|möglich|vermutlich|nicht nachgewiesen|wahrscheinlich)\b/i;

const isOverclaim = (sentence) => CLAIMS.some((claim) => claim.test(sentence)) && !NEGATION.test(sentence) && !DOUBT.test(sentence);

/** The first sentence that says too much, or undefined. Doubt in one sentence does not excuse another. */
export function findOverclaim(text) {
  return String(text || '').split(/[.!?;]\s+/).find(isOverclaim);
}

/** The same text, with a word of doubt in every sentence that says too much. */
export function withoutOverclaims(text, lang) {
  return String(text || '').split(/([.!?;]\s+)/).map((part, i) => (i % 2 === 0 && isOverclaim(part) ? doubted(part, lang) : part)).join('');
}

function doubted(sentence, lang) {
  const softer = sentence.replace(/\b(kan|kunt|kunnen)\b/i, '$1 mogelijk').replace(/\b(?:can|could)\b/i, 'might be able to');
  if (!isOverclaim(softer)) return softer;
  // A first letter that starts an abbreviation ("API") stays a capital.
  return `${lang === 'nl' ? 'Mogelijk' : 'Possibly'}: ${/^\p{Lu}\p{Lu}/u.test(sentence) ? sentence : sentence.charAt(0).toLowerCase() + sentence.slice(1)}`;
}
