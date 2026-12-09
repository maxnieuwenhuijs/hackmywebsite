import Link from "next/link";
import { Icon } from "@/components/icon";

// The two shapes of every explanation in the portal, after the sign-in notice (src/app/login/page.tsx):
// short lines that each start with an icon, and the rest behind a small info toggle. Neither uses a hook,
// so server and client components can both use them, and the toggle works without JavaScript.

/** One short line: the icon first, then the text. */
export type IconLine = [icon: string, text: React.ReactNode];

/** Short lines, each with its own icon. Give a line a stable text: the text is its key. */
export function IconLines({ lines, className = "" }: { lines: IconLine[]; className?: string }) {
  return (
    <ul className={`grid gap-1.5 text-[13px] leading-5 text-slate-600 ${className}`}>
      {lines.map(([icon, text], index) => (
        <li key={`${icon}-${index}`} className="flex items-start gap-2">
          <Icon name={icon} size={16} className="mt-0.5 shrink-0 text-blue-700" />
          <span className="min-w-0 break-words">{text}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * The longer explanation behind a small toggle with an info icon, closed unless `open` says otherwise.
 * `href` adds a link to the page where the subject is described at length.
 */
export function MoreInfo({
  label,
  children,
  href,
  hrefLabel,
  open = false,
  className = "",
}: {
  label: string;
  children: React.ReactNode;
  href?: string;
  hrefLabel?: string;
  open?: boolean;
  className?: string;
}) {
  return (
    <details open={open} className={`group ${className}`} data-more-info>
      <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 rounded-[2px] text-xs font-medium text-slate-600 hover:text-slate-900 [&::-webkit-details-marker]:hidden">
        <Icon name="info" size={16} className="text-blue-700" />
        <span>{label}</span>
        <Icon name="expand_more" size={16} className="text-slate-400 transition-transform duration-200 group-open:rotate-180" />
      </summary>
      <div className="mt-2 rounded-[2px] border border-slate-200 bg-slate-50 p-3 text-xs leading-5 text-slate-600">
        {children}
        {href && hrefLabel ? (
          <Link className="mt-2 inline-flex items-center gap-1 font-medium text-blue-700 hover:underline" href={href}>
            {hrefLabel}
            <Icon name="arrow_forward" size={14} />
          </Link>
        ) : null}
      </div>
    </details>
  );
}
