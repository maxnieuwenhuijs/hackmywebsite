"""Makes what the PDF maker needs from the web fonts the site already has.

  python -I report-kit/fonts/make-pdf-fonts.py <repo root>

It writes two things, and is only run again when a font of the site changes:

  report-kit/fonts/pdf/*.ttf   the letters of the PDF. A PDF cannot hold a variable font or a
                               WOFF2 file, so every face is pinned at one weight and written as
                               plain TrueType. Hinting and the layout tables a PDF maker does not
                               read are left out; kerning stays.
  report-kit/pdf/wordmark.mjs  the logo's name as a drawing, so the PDF shows the logo exactly as
                               the site does without carrying two more fonts for thirteen letters.

Needs fontTools and brotli (pip install fonttools brotli). The fonts keep their SIL Open Font
License; the licence texts sit beside the files.
"""
import os
import sys

from fontTools import subset
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

REPO = sys.argv[1]
SITE = os.path.join(REPO, "apps", "web", "public", "fonts", "v1")
# Geist Mono travels with the Next.js package the site is built on
NEXT = os.path.join(REPO, "apps", "web", "node_modules", "next", "dist", "next-devtools", "server", "font")
OUT = os.path.join(REPO, "report-kit", "fonts", "pdf")
WORDMARK = os.path.join(REPO, "report-kit", "pdf", "wordmark.mjs")

# name of the result, source file, weight, and what the face is called inside the file
FACES = [
    ("inter-400", os.path.join(SITE, "inter-latin.woff2"), 400, ("Inter", "Regular")),
    ("inter-400-ext", os.path.join(SITE, "inter-latin-ext.woff2"), 400, ("Inter", "Regular")),
    ("inter-600", os.path.join(SITE, "inter-latin.woff2"), 600, ("Inter", "SemiBold")),
    ("inter-600-ext", os.path.join(SITE, "inter-latin-ext.woff2"), 600, ("Inter", "SemiBold")),
    ("fraunces-600", os.path.join(SITE, "fraunces-latin.woff2"), 600, ("Fraunces", "SemiBold")),
    ("fraunces-600-ext", os.path.join(SITE, "fraunces-latin-ext.woff2"), 600, ("Fraunces", "SemiBold")),
    ("geist-mono-400", os.path.join(NEXT, "geist-mono-latin.woff2"), 400, ("Geist Mono", "Regular")),
    ("geist-mono-400-ext", os.path.join(NEXT, "geist-mono-latin-ext.woff2"), 400, ("Geist Mono", "Regular")),
]


def pinned(source, weight):
    font = TTFont(source)
    if "fvar" in font:
        font = instancer.instantiateVariableFont(font, {"wght": weight})
    return font


def make(name, source, weight, called):
    font = pinned(source, weight)
    options = subset.Options()
    options.layout_features = ["kern"]
    options.hinting = False
    options.notdef_outline = True
    options.glyph_names = False
    options.name_IDs = [0, 1, 2, 4, 6, 13, 14]
    options.name_languages = [0x409]
    options.legacy_kern = False
    options.drop_tables += ["STAT", "MVAR", "HVAR", "avar", "gasp", "GDEF", "GSUB", "DSIG", "meta"]
    tool = subset.Subsetter(options)
    unicodes = set()
    for table in font["cmap"].tables:
        unicodes.update(table.cmap.keys())
    tool.populate(unicodes=unicodes)
    tool.subset(font)
    # a pinned face still carries the name of the variable font it came from: say what it is now
    family, style = called
    names = font["name"]
    for name_id, value in ((1, family), (2, style), (4, f"{family} {style}"), (6, f"{family.replace(' ', '')}-{style}")):
        names.removeNames(nameID=name_id)
        names.setName(value, name_id, 3, 1, 0x409)
    font.flavor = None
    target = os.path.join(OUT, name + ".ttf")
    font.save(target)
    check = TTFont(target)
    print(f"{name}.ttf  {os.path.getsize(target):>6} bytes  {check['maxp'].numGlyphs:>4} glyphs  weight {weight}")


def pair_kern(font, left, right):
    """How much closer two glyphs stand than their widths say."""
    if "GPOS" not in font:
        return 0
    gpos = font["GPOS"].table
    total = 0
    seen = set()
    for record in gpos.FeatureList.FeatureRecord:
        if record.FeatureTag != "kern":
            continue
        for index in record.Feature.LookupListIndex:
            if index in seen:
                continue
            seen.add(index)
            lookup = gpos.LookupList.Lookup[index]
            for sub in lookup.SubTable:
                if lookup.LookupType == 9:
                    sub = sub.ExtSubTable
                if sub.LookupType != 2 or left not in sub.Coverage.glyphs:
                    continue
                if sub.Format == 1:
                    pairs = sub.PairSet[sub.Coverage.glyphs.index(left)].PairValueRecord
                    hit = [pair for pair in pairs if pair.SecondGlyph == right]
                    if hit:
                        total += getattr(hit[0].Value1, "XAdvance", 0) or 0
                        break
                else:
                    first = sub.ClassDef1.classDefs.get(left, 0)
                    second = sub.ClassDef2.classDefs.get(right, 0)
                    value = sub.Class1Record[first].Class2Record[second].Value1
                    total += (getattr(value, "XAdvance", 0) or 0) if value else 0
                    break
    return total


def outline(source, weight, text, tracking):
    """A word as one path in thousandths of the letter size, y upwards, and its width."""
    font = pinned(source, weight)
    scale = 1000 / font["head"].unitsPerEm
    cmap = font.getBestCmap()
    glyphs = font.getGlyphSet()
    metrics = font["hmtx"].metrics
    pen = SVGPathPen(glyphs, ntos=lambda value: str(round(value, 1)).rstrip("0").rstrip("."))
    x = 0
    names = [cmap[ord(char)] for char in text]
    for index, name in enumerate(names):
        glyphs[name].draw(TransformPen(pen, (scale, 0, 0, scale, x, 0)))
        x += metrics[name][0] * scale + tracking * 1000
        if index + 1 < len(names):
            x += pair_kern(font, name, names[index + 1]) * scale
    return pen.getCommands(), round(x - tracking * 1000, 1)


os.makedirs(OUT, exist_ok=True)
for face in FACES:
    make(*face)

# the logo, as apps/web/src/components/logo.tsx and the report's .brand draw it:
# the name in Fraunces 400 with the letters 0.02 em closer, ".ai" in Reddit Sans italic
name_path, name_width = outline(os.path.join(SITE, "fraunces-latin.woff2"), 400, "hackmywebsite", -0.02)
ai_path, ai_width = outline(os.path.join(SITE, "reddit-sans-italic-latin.woff2"), 400, ".ai", 0)
with open(WORDMARK, "w", encoding="utf-8", newline="\n") as handle:
    handle.write(
        "// wordmark.mjs - the logo's name as a drawing. Written by report-kit/fonts/make-pdf-fonts.py:\n"
        "// do not edit by hand. The paths are in thousandths of the letter size, y upwards, starting\n"
        "// on the baseline. Fraunces and Reddit Sans, SIL Open Font License.\n\n"
        f"export const WORDMARK_NAME = {{ width: {name_width}, d: '{name_path}' }};\n"
        f"export const WORDMARK_AI = {{ width: {ai_width}, d: '{ai_path}' }};\n"
    )
print(f"wordmark.mjs  name {name_width}  ai {ai_width}  {os.path.getsize(WORDMARK)} bytes")
