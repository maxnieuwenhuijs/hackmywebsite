# Messages

The text of the customer-facing site, one JSON file per language. `en.json` is the source: every
key exists there. The other files start as English copies; translate them in place.

A key that is missing in a locale file falls back to English, so a half-done file never breaks a
page. Never add a key that is not in `en.json`: `tests/unit/i18n-messages.test.mjs` refuses it,
and it also checks that every translation has exactly the placeholders of the English text.

The staff console (`/admin`, and the staff second-factor pages under `/login/two-factor`) is in
`admin.*`, in `en.json` and `nl.json` only. The other files do not carry it, so staff who chose
another language see the console in English. It follows the same language choice as the portal.
Staff alert mails, audit log rows, stored notes and outward staff documents (exports, the
authorization record, the run dossier) stay English and are not in these files.
Customer mail (`emails.*`), notifications (`notifications.*`) and the sealed report (`report.*`) are
written in the account's language (`User.locale`, see `src/lib/user-locale.ts`). `NEW-KEYS.md` lists
the keys added for them that still need translating.

## Languages (31)

The picker shows the three-letter code next to a round flag, in this order.

| Code | Locale | File | Flag | Name |
|---|---|---|---|---|
| ENG | en | en.json (source) | gb | English |
| DEU | de | de.json | de | Deutsch |
| FRA | fr | fr.json | fr | Français |
| NLD | nl | nl.json | nl | Nederlands |
| SPA | es | es.json | es | Español |
| ITA | it | it.json | it | Italiano |
| POR | pt | pt.json | pt | Português |
| POL | pl | pl.json | pl | Polski |
| BUL | bg | bg.json | bg | Български |
| CES | cs | cs.json | cz | Čeština |
| DAN | da | da.json | dk | Dansk |
| ELL | el | el.json | gr | Ελληνικά |
| EST | et | et.json | ee | Eesti |
| FIN | fi | fi.json | fi | Suomi |
| HRV | hr | hr.json | hr | Hrvatski |
| HUN | hu | hu.json | hu | Magyar |
| LAV | lv | lv.json | lv | Latviešu |
| LIT | lt | lt.json | lt | Lietuvių |
| NOR | nb | nb.json | no | Norsk bokmål |
| RON | ro | ro.json | ro | Română |
| SLK | sk | sk.json | sk | Slovenčina |
| SLV | sl | sl.json | si | Slovenščina |
| SWE | sv | sv.json | se | Svenska |
| UKR | uk | uk.json | ua | Українська |
| JPN | ja | ja.json | jp | 日本語 |
| KOR | ko | ko.json | kr | 한국어 |
| TUR | tr | tr.json | tr | Türkçe |
| RUS | ru | ru.json | ru | Русский |
| ZHO | zh | zh.json | cn | 中文 |
| HIN | hi | hi.json | in | हिन्दी |
| ARA | ar | ar.json | sa | العربية (right to left) |

The list lives in `src/i18n/config.ts`. Adding a language there needs its file here and an import
in `src/i18n/messages.ts`.

## Key structure

Keys are nested by page or component, for example:

- `meta`, `footer`, `siteHeader`, `languagePicker`: shared chrome.
- `home`, `scrollFilm`, `swarmRoles`, `reviews`: the homepage.
- `login`, `confirmAddress`, `abuse`, `delivery`, `sampleReport`, `intel`: public pages.
- `packages`, `tiers`: names, summaries and contents of the packages.
- `portal.*`: the signed-in portal (`shell`, `dashboard`, `assessments`, `newTest`, `orders`,
  `run`, `status`, `runStatus`, `finalReport`, `swarm`, `explainer`, `domains`, `wallet`,
  `account`, `notifications`, `reportKey`).
- `admin.*`: the staff console, English and Dutch only (`common`, `shell`, `enums` and one section
  per page or component).

Some sentences are split over several keys (for example a part before a link, the link text and
the part after it). Translate each part so the whole reads naturally; leave a part empty (`""`) if
your language does not need it.

## Placeholders (ICU MessageFormat)

- `{host}`, `{price}`, `{date}` and the like are filled in by the code. Keep them exactly as
  written, untranslated; you may move them within the sentence.
- Plurals: `{count, plural, one {# finding} other {# findings}}`. Keep the variable name and
  `plural`; translate the text inside the braces and add the categories your language needs
  (`zero`, `one`, `two`, `few`, `many`, `other`; `other` is required).
- `{x, select, yes {...} other {...}}`: translate only the text inside the braces.
- A literal brace is written between apostrophes: `'{id}'`. Leave those as they are.
- Amounts, numbers and dates are formatted per language by the code; do not write them into the text.

## Never translate

- hackmywebsite.ai and email addresses.
- The agent names: Mapper, Access, Injector, Impact, Overseer.
- The tier names Recon, Pentest, Deep (the Quick scan package name may be translated).
- The brand lines of the homepage hero ("You gotta hack yourself / before they wreck yourself."
  and the rap lines under it). They are not in these files and stay English everywhere.
- Technical identifiers in examples (HTTP headers, paths, code).

## Tone

Plain and calm, as if explaining to a site owner who is not a security expert. Short sentences, no
jargon where a plain word works, no hype. No em dash: use a colon, comma or full stop instead. No
emoji.
