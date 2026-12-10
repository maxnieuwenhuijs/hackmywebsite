import Link from "next/link";
import { Icon } from "@/components/icon";
import type { Guide } from "@/lib/guides";

/**
 * One guide as a card: its kind, its title and one line about it. The whole card is the link.
 * `href` is the address of the guide in the language of the page (hrefFor in src/lib/page-languages.ts).
 */
export function GuideCard({ guide, href, kind, title, summary, read }: { guide: Guide; href: string; kind: string; title: string; summary: string; read: string }) {
  return (
    <Link
      href={href}
      className="card-lift group flex h-full flex-col rounded-[2px] border border-slate-200 bg-white p-6 hover:border-slate-300"
    >
      <span className="flex items-center gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[2px] border border-slate-200 text-slate-500">
          <Icon name={guide.icon} size={18} />
        </span>
        <span className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-400">{kind}</span>
      </span>
      <h3 className="mt-5 text-base font-semibold leading-6 text-slate-900">{title}</h3>
      <p className="mt-2 text-sm leading-6 text-slate-500">{summary}</p>
      <span className="mt-auto flex items-center gap-1.5 pt-6 text-sm font-medium text-blue-700">
        {read}
        <Icon name="arrow_forward" size={16} className="transition-transform group-hover:translate-x-0.5" />
      </span>
    </Link>
  );
}
