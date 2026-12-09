/**
 * The logo: a terminal prompt and the name. "hackmywebsite" is set in the title font, ".ai" in
 * the accent font and in blue, like the two lines of the homepage title. The mark is the same
 * drawing as the favicon (src/app/icon.svg), the mail mark (public/email/mark.png, see
 * src/lib/email-core.ts) and the logo in the generated report (report_kit_build.mjs and
 * report-kit/voorbeeld.html in the repository root): change them together.
 */
export function Logo({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-1.5 text-slate-900 sm:gap-2 ${className}`}>
      <svg
        viewBox="0 0 24 24"
        className="h-[18px] w-[18px] shrink-0"
        fill="none"
        strokeWidth={1.75}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M4 7l6.5 5L4 17" stroke="currentColor" />
        <path d="M13 17h7" className="stroke-blue-600" />
      </svg>
      <span className="whitespace-nowrap font-display text-[15px] font-normal leading-none tracking-[-0.02em] sm:text-[17px]">
        hackmywebsite
        <span className="font-accent italic tracking-normal text-blue-600">.ai</span>
      </span>
    </span>
  );
}
