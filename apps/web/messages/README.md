# Messages

The text of the customer-facing site, one JSON file per language. `en.json` is the source: every
key exists there. The other files start as English copies; translate them in place.

A key that is missing in a locale file falls back to English, so a half-done file never breaks a
page. Never add a key that is not in `en.json`: `tests/unit/i18n-messages.test.mjs` refuses it,
and it also checks that every translation has exactly the placeholders of the English text. It
fails too while a customer text (anything but `admin.*` and `guides.*`) is still in English.

The staff console (`/admin`, and the staff second-factor pages under `/login/two-factor`) is in
`admin.*`, in `en.json` and `nl.json` only. The other files do not carry it, so staff who chose
another language see the console in English. It follows the same language choice as the portal.
Staff alert mails, audit log rows, stored notes and outward staff documents (exports, the
authorization record, the run dossier) stay English and are not in these files.
The two PDF files of a signed authorization on the Domains page are English too: the statement a
signer signs and the record of it (`src/lib/authorization-letter.ts`). Staff check the signed copy
against that text, and the PDF writer holds Latin letters only. Only the labels of their download
links are in these files (`portal.domains.manual.download` and `.record`).
The statement a customer accepts with a test (`portal.newTest.statement`, and the names of the four
documents in `portal.newTest.documents`) is legal text. Its English is the copy of
`src/lib/authorization.ts`, and a change in any language needs a new `AUTHORIZATION_VERSION`:
`tests/unit/runs-authorization.test.mjs` says how.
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
- `login`, `confirmAddress`, `abuse`, `delivery`, `sampleReport`, `intel`, `referral`: public pages.
- `guides`: the guides page and the guides themselves (`guides.items.<key>`, one per page under
  `/guides`). See "Guides" below.
- `packages`, `tiers`: names, summaries and contents of the packages.
- `portal.*`: the signed-in portal (`shell`, `dashboard`, `assessments`, `newTest`, `orders`,
  `run`, `status`, `runStatus`, `finalReport`, `swarm`, `explainer`, `domains`, `wallet`,
  `account`, `notifications`, `reportKey`).
- `admin.*`: the staff console, English and Dutch only (`common`, `shell`, `enums` and one section
  per page or component).

Some sentences are split over several keys (for example a part before a link, the link text and
the part after it). Translate each part so the whole reads naturally; leave a part empty (`""`) if
your language does not need it.

`notifications.lines.*` are whole sentences. A notice is a few of them after each other, so each one
has to read well on its own.

## Guides

`guides.items.<key>` holds one guide: `title`, `metaTitle` and `metaDescription` (what a search
result shows: at most 55 and 160 characters), `summary` (one line, on the cards), `intro`,
`takeaways`, `sections` and `faq`. Lists are numbered objects (`"0"`, `"1"`, ...). A section has a
`title` and any of `p` (paragraphs), `steps` (numbered, each with `title` and `text`), `points`
(the same without numbers), `list`, `table` (`head` and `rows`) and `after` (paragraphs under them).
The English file decides how many there are: a translation follows its numbers. Which guides exist,
their addresses and their code samples are in `src/lib/guides.ts`, not here.

The guides are in English and Dutch (see `NEW-KEYS.md`). A guide that a locale file does not
translate is shown in English and marked as English for browsers and search engines. Translate a
guide whole, not half: its title decides whether the page counts as translated, and a translated
guide gets its own address in that language (see "Language addresses" below). Translate the
labels of the guides page (`guides.*` without `items`) in the same go, all of them.
`tests/unit/guides.test.mjs` refuses a half guide, a title that is still English, and a
`metaTitle`, `metaDescription` or `summary` that is too long for a search result or a card.

Guide text may carry two marks. Keep them exactly as they are and translate only the words:

- `` `_hackmywebsite` ``: a value between backticks is shown as code. Never translate it.
- `[words](/guides/verify-domain-ownership)`: a link. Translate the words between the square
  brackets and leave the address between the round brackets alone.

Prices, periods and run times in a guide are placeholders (`{quick}`, `{proofDays}`, `{pentestTime}`
and the like). Never write an amount or a number of days into the text.

`guides.figures.<name>` holds the words of one screen that the guides show: `alt` says what is on
the screen for a reader who cannot see it, and `caption` is the line under the picture (it may carry
a link). Which guide shows which screen is in `src/lib/guides.ts`. The pictures themselves are in
`public/guide-screens/<language>/` and exist in English and Dutch: a language without its own
pictures shows the English ones, so translate `guides.figures` only together with pictures in that
language (the README of the app, "Guide screens", says how they are made). Name the buttons and
pages in `alt` the way the pictures of that language show them.

## Language addresses

Four kinds of public page have an address per language: the homepage, the sample report, the guides
page and every guide. English has the address without a prefix (`/guides/<slug>`); every other
language has its code in front (`/nl/guides/<slug>`, and `/nl` for the homepage). Search engines
index each address in its own language, and each page names the others (`hreflang`) and is listed
in the sitemap. Every other page keeps one address and follows the cookie or the browser language.

A language only gets its address for a page when its file has its own text for it. One message per
page decides that: the language counts when its file has the message and it differs from English.

| Page | The message that decides |
|---|---|
| `/` | `meta.description` |
| `/sample-report` | `sampleReport.metaTitle` |
| `/guides` | `guides.metaTitle` |
| `/guides/<slug>` | `guides.items.<key>.title` |

So translating a page is all it takes: its address, its `hreflang` line and its sitemap entry
follow by themselves (`src/lib/page-languages.ts`). Until then the language's address for that page
leads to the English one, so an English fallback is never offered as a translation. Do not
translate one of these four messages before the rest of its page.

Links in a message always carry the plain address (`/guides/<slug>`, `/sample-report`), in every
language: the page turns them into the address of the language it is shown in.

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
- The agent names: Mapper, Access, Injector, Impact, Overseer, and the specialists Frontend, API,
  Cloud, Session and Logic (the last five are in the code, not in these files).
- The tier names Recon, Pentest, Deep (the Quick scan package name may be translated).
- The brand lines of the homepage hero ("You gotta hack yourself / before they wreck yourself."
  and the rap lines under it). They are not in these files and stay English everywhere.
- Technical identifiers in examples (HTTP headers, paths, code).

## Tone

Plain and calm, as if explaining to a site owner who is not a security expert. Short sentences, no
jargon where a plain word works, no hype. No em dash: use a colon, comma or full stop instead. No
emoji.
