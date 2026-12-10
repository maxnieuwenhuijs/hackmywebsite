import Link from "next/link";
import { parseInline } from "@/lib/guides";

/** Guide text with its two marks drawn: `code` and [words](/path). See parseInline in src/lib/guides.ts. */
export function RichText({ text }: { text: string }) {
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
              href={part.href}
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
