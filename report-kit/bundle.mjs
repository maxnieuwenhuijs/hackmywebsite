// bundle.mjs - inline the report kit into one self-contained, shareable HTML file.
// Usage: node report-kit/bundle.mjs <in.html> <out.html>
// Local <link rel="stylesheet"> and <script src> tags are replaced by their file
// contents; remote ones (Google Fonts) stay as they are. A font file the stylesheet
// names (url("fonts/...woff2")) goes into the page as well, as a data address.
// A kit report also gets its scroll intro here (story.mjs), made from the report as it is now,
// so a report that was edited by hand never keeps an intro that says something else.
import fs from 'node:fs';
import path from 'node:path';
import { isKitReport, stripStory, withStory } from './story.mjs';

const [input, output] = process.argv.slice(2);
if (!input || !output) { console.error('usage: node bundle.mjs <in.html> <out.html>'); process.exit(2); }

const base = path.dirname(path.resolve(input));
const read = (ref) => fs.readFileSync(path.resolve(base, ref), 'utf8');
const isRemote = (ref) => /^(https?:)?\/\//.test(ref);
/** A stylesheet with its own font files written into it: the report then needs nothing beside itself. */
const withFonts = (css, dir) => css.replace(/url\("(fonts\/[A-Za-z0-9._-]+\.woff2)"\)/g, (whole, ref) => {
  try {
    return `url(data:font/woff2;base64,${fs.readFileSync(path.resolve(dir, ref)).toString('base64')})`;
  } catch {
    // a report without its title face still reads: a title falls back to the reader's own serif
    console.error(`bundle: the font ${ref} is missing, the report goes out without it`);
    return whole;
  }
});

let html = fs.readFileSync(input, 'utf8');
if (isKitReport(html)) {
  try {
    html = withStory(html);
  } catch (error) {
    // no intro is better than one that disagrees with the report
    console.error(`bundle: the report goes out without its intro (${error.message})`);
    try { html = stripStory(html); } catch { /* a marker without its partner: the page stays as it is */ }
  }
}
html = html.replace(/<link rel="stylesheet" href="([^"]+)">/g, (tag, href) =>
  isRemote(href) ? tag : `<style>\n${withFonts(read(href), path.dirname(path.resolve(base, href)))}</style>`);
html = html.replace(/<script src="([^"]+)"><\/script>/g, (tag, src) =>
  isRemote(src) ? tag : `<script>\n${read(src).replace(/<\/script/gi, '<\\/script')}</script>`);

fs.writeFileSync(output, html, 'utf8');
console.log(output);
