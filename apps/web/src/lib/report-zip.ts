// What is inside the ZIP a customer downloads from an opened report (owner request of 17 December 2026).
//
// The archive is made in the customer's browser (src/components/delivery-unlock.tsx), from the report that
// was just opened there. It unpacks to three folders and one page that explains them:
//
//   START HERE - what is in this folder.html                 the explanation, in every language of the site
//   1 - View in your browser (best experience, interactive)/  the report as it was sealed: one HTML file
//   2 - Report (PDF)/                                          the PDF document the report carries, when it has one
//   _data (this is your data, keep it safe)/manifest.json        facts about the download: site, date, hashes
//
// The names are English and plain ASCII on purpose: they must unpack the same on every computer and in
// every archive program, also one that does not read UTF-8 names. The explanation is what speaks the
// reader's language. It is one page that stands on its own: no file of ours or of anybody else is fetched
// when it is opened, and nothing in it comes from the customer or from the tested site.
//
// No imports on purpose: unit tests load this file directly (tests/unit/sealed-zip.test.mjs).

export const ZIP_README = "START HERE - what is in this folder.html";
export const ZIP_BROWSER_FOLDER = "1 - View in your browser (best experience, interactive)";
export const ZIP_PDF_FOLDER = "2 - Report (PDF)";
export const ZIP_DATA_FOLDER = "_data (this is your data, keep it safe)";
export const ZIP_MANIFEST = "manifest.json";

export type ZipPaths = { readme: string; html: string; pdf: string | null; manifest: string };

/** Where each file goes in the archive. `pdf` is null for a report that carries no PDF document. */
export function zipPaths(files: { html: string; pdf: string | null }): ZipPaths {
  return {
    readme: ZIP_README,
    html: `${ZIP_BROWSER_FOLDER}/${files.html}`,
    pdf: files.pdf ? `${ZIP_PDF_FOLDER}/${files.pdf}` : null,
    manifest: `${ZIP_DATA_FOLDER}/${ZIP_MANIFEST}`,
  };
}

/** The texts of the explanation in one language (messages/*.json, "reportZip"). */
export const README_TEXT_KEYS = ["title", "browserTitle", "browserText", "pdfTitle", "pdfText", "dataTitle", "dataText", "safe", "care", "help"] as const;
export type ReadmeTexts = Record<(typeof README_TEXT_KEYS)[number], string>;
export type ReadmeLanguage = { locale: string; name: string; dir: "ltr" | "rtl"; texts: ReadmeTexts };

const PDF_START = "<!--pdf-->";
const PDF_END = "<!--/pdf-->";

/** The explanation for a report without a PDF document: the same page without the lines about the PDF folder. */
export function readmeWithoutPdf(html: string): string {
  let out = "";
  let rest = html;
  for (;;) {
    const start = rest.indexOf(PDF_START);
    if (start < 0) return out + rest;
    const end = rest.indexOf(PDF_END, start);
    if (end < 0) return out + rest;
    out += rest.slice(0, start);
    rest = rest.slice(end + PDF_END.length);
  }
}

function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

const icon = (name: string, size = 24) => `<svg class="i" width="${size}" height="${size}" aria-hidden="true"><use href="#i-${name}"/></svg>`;

// Line drawings, one per thing the page talks about. Drawn here so the page needs no font and no picture file.
const ICONS = `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>
<symbol id="i-folder" viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></symbol>
<symbol id="i-browser" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18"/><path d="M6 6.5h.01M8.5 6.5h.01M11 6.5h.01"/><path d="M10.5 12.5l6 2.2-2.5 1-1 2.5z"/></symbol>
<symbol id="i-pdf" viewBox="0 0 24 24"><path d="M7 3h7l5 5v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M14 3v5h5"/><path d="M9 13h6M9 17h6"/></symbol>
<symbol id="i-data" viewBox="0 0 24 24"><ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6"/><path d="M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6"/></symbol>
<symbol id="i-lock" viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/><path d="M12 15v2"/></symbol>
<symbol id="i-shield" viewBox="0 0 24 24"><path d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6z"/><path d="M9 12l2 2 4-4"/></symbol>
<symbol id="i-mail" viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/></symbol>
<symbol id="i-globe" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18"/></symbol>
<symbol id="i-star" viewBox="0 0 24 24"><path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9L12 16.9l-5.2 2.8 1-5.9-4.3-4.1 5.9-.8z"/></symbol>
<symbol id="i-print" viewBox="0 0 24 24"><path d="M7 8V4h10v4"/><rect x="4" y="8" width="16" height="8" rx="2"/><path d="M7 14h10v6H7z"/></symbol>
<symbol id="i-click" viewBox="0 0 24 24"><path d="M9 9l10 4-4.2 1.8L13 19z"/><path d="M5 5l1.5 1.5M9 3v2M3 9h2"/></symbol>
<symbol id="i-check" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M8 12l3 3 5-6"/></symbol>
</defs></svg>`;

const STYLE = `
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:#f8fafc;color:#0f172a;font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans",sans-serif}
.i{fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;flex:none}
.wrap{max-width:720px;margin:0 auto;padding:24px 20px 56px}
.top{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;padding-bottom:16px;border-bottom:1px solid #e2e8f0}
.brand{font-weight:600;letter-spacing:-.01em}
.brand b{color:#2563eb;font-weight:600}
.pick{display:inline-flex;align-items:center;gap:8px;color:#475569}
.pick select{font:inherit;padding:6px 10px;border:1px solid #cbd5e1;border-radius:2px;background:#fff;color:#0f172a}
h1{display:flex;align-items:center;gap:12px;margin:28px 0 20px;font-size:28px;line-height:1.2;letter-spacing:-.02em}
h1 .i{color:#2563eb}
.items{list-style:none;margin:0;padding:0;display:grid;gap:12px}
.item{display:flex;gap:16px;padding:18px;background:#fff;border:1px solid #e2e8f0;border-radius:2px}
.badge{display:flex;align-items:center;justify-content:center;width:56px;height:56px;border-radius:2px;background:#eff6ff;color:#2563eb;flex:none}
.item.quiet .badge{background:#f1f5f9;color:#475569}
.item h2{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin:0;font-size:18px;line-height:1.3}
.best{display:inline-flex;color:#d97706}
.where{display:inline-flex;align-items:center;gap:6px;max-width:100%;margin:8px 0 0;padding:4px 8px;background:#f1f5f9;border-radius:2px;color:#334155;font:13px/1.4 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;overflow-wrap:anywhere}
.item p.text{margin:8px 0 0;color:#475569}
.does{display:flex;gap:10px;margin-top:10px;color:#94a3b8}
.notes{list-style:none;margin:20px 0 0;padding:0;display:grid;gap:10px}
.notes li{display:flex;gap:12px;align-items:flex-start;color:#475569}
.notes .i{margin-top:2px;color:#64748b}
.notes a{color:#2563eb}
[dir=rtl] .where{direction:ltr;unicode-bidi:isolate}
@media print{body{background:#fff}.pick{display:none}.item{break-inside:avoid}}
`;

// The page shows the reader's own language when it has it, and English otherwise. Without scripts every
// language is on the page, one under the other.
const SCRIPT = `(function(){var s=[].slice.call(document.querySelectorAll("section[data-lang]"));var p=document.getElementById("lang");if(!s.length||!p)return;var have=s.map(function(x){return x.getAttribute("data-lang")});function show(l){if(have.indexOf(l)<0)l=have[0];s.forEach(function(x){x.hidden=x.getAttribute("data-lang")!==l});p.value=l;document.documentElement.lang=l}var want=(navigator.languages&&navigator.languages.length?navigator.languages:[navigator.language||"en"]).map(function(x){x=String(x).toLowerCase().split("-")[0];return x==="no"||x==="nn"?"nb":x});var pick=have[0];for(var i=0;i<want.length;i++){if(have.indexOf(want[i])>=0){pick=want[i];break}}p.addEventListener("change",function(){show(p.value)});show(pick)})();`;

function where(folder: string): string {
  return `<p class="where" dir="ltr">${icon("folder", 16)}<span>${escapeHtml(folder)}</span></p>`;
}

function section(language: ReadmeLanguage, email: string): string {
  const t = (key: keyof ReadmeTexts) => escapeHtml(language.texts[key]);
  // The address in the last line is something to press.
  const safeEmail = escapeHtml(email);
  const help = t("help").replaceAll(safeEmail, `<a href="mailto:${safeEmail}" dir="ltr">${safeEmail}</a>`);
  return `<section lang="${escapeHtml(language.locale)}" dir="${language.dir}" data-lang="${escapeHtml(language.locale)}" hidden>
<h1>${icon("folder", 32)}<span>${t("title")}</span></h1>
<ol class="items">
<li class="item"><span class="badge">${icon("browser", 30)}</span><div><h2><span>${t("browserTitle")}</span><span class="best">${icon("star", 20)}</span></h2>${where(ZIP_BROWSER_FOLDER)}<p class="text">${t("browserText")}</p><div class="does">${icon("click", 20)}${icon("check", 20)}</div></div></li>
${PDF_START}<li class="item"><span class="badge">${icon("pdf", 30)}</span><div><h2><span>${t("pdfTitle")}</span></h2>${where(ZIP_PDF_FOLDER)}<p class="text">${t("pdfText")}</p><div class="does">${icon("print", 20)}${icon("mail", 20)}</div></div></li>${PDF_END}
<li class="item quiet"><span class="badge">${icon("data", 30)}</span><div><h2><span>${t("dataTitle")}</span></h2>${where(ZIP_DATA_FOLDER)}<p class="text">${t("dataText")}</p><div class="does">${icon("check", 20)}</div></div></li>
</ol>
<ul class="notes">
<li>${icon("lock")}<span>${t("safe")}</span></li>
<li>${icon("shield")}<span>${t("care")}</span></li>
<li>${icon("mail")}<span>${help}</span></li>
</ul>
</section>`;
}

/**
 * The explanation page of the archive: one section per language, the first one being the page's own.
 * `email` is the address the last line names; a text that carries it gets a link there.
 */
export function zipReadmeHtml(languages: readonly ReadmeLanguage[], email: string): string {
  if (languages.length === 0) throw new Error("The explanation needs at least one language.");
  const options = languages.map((language) => `<option value="${escapeHtml(language.locale)}">${escapeHtml(language.name)}</option>`).join("");
  return `<!doctype html>
<html lang="${escapeHtml(languages[0].locale)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>hackmywebsite.ai</title>
<style>${STYLE}</style>
<noscript><style>section[hidden]{display:block!important}section + section{margin-top:40px;padding-top:8px;border-top:1px solid #e2e8f0}.pick{display:none}</style></noscript>
</head>
<body>
${ICONS}
<div class="wrap">
<div class="top"><span class="brand">hackmywebsite<b>.ai</b></span><label class="pick">${icon("globe", 20)}<select id="lang" aria-label="Language">${options}</select></label></div>
${languages.map((language) => section(language, email)).join("\n")}
</div>
<script>${SCRIPT}</script>
</body>
</html>
`;
}
