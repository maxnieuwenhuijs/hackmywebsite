import Link from "next/link";
import { getLocale } from "@/i18n/server";
import { parseInline } from "@/lib/guides";
import { hrefFor } from "@/lib/page-languages";

/**
 * Guide text with its two marks drawn: `code` and [words](/path). See parseInline in src/lib/guides.ts.
 * A link to a page that has an address per language leads to the one of the language shown, so
 * the message files carry the plain address ("/guides/<slug>") in every language.
 */
export async function RichText({ text }: { text: string }) {
  const locale = await getLocale();
  return (
    <>
      {parseInline(text).map((part, index) => {
        if (part.type === "code") {
          return (
            <code
              key={index}
              className="rounded-[2px] border border-slate-200 bg-slate-50 px-1 py-0.5 font-code text-[0.86em] text-slate-800 [overflow-wrap:anywhere]"
            >
              {part.text}
            </code>
          );
        }
        if (part.type === "link") {
          return (
            <Link
              key={index}
              href={hrefFor(locale, part.href)}
              className="font-medium text-blue-700 underline decoration-blue-200 underline-offset-4 hover:decoration-blue-700"
            >
              {part.text}
            </Link>
          );
        }
        return part.text;
      })}
    </>
  );
}

/** Structured data for search engines. The text is our own, and "<" is escaped so it can never close the script. */
export function JsonLd({ data }: { data: unknown }) {
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(data).replace(/</g, "\\u003c") }} />;
}
