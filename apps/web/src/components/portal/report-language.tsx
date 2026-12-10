import { Icon } from "@/components/icon";
import { REPORT_LANGUAGES, reportLanguage } from "@/lib/report-languages";

/** The language of the report, picked on one line before a test starts. It opens on the visitor's own language. */
export function ReportLanguageField({ label, locale, className = "" }: { label: string; locale: string; className?: string }) {
  return (
    <label className={`flex flex-wrap items-center gap-x-4 gap-y-2 ${className}`} data-report-language>
      <span className="flex items-center gap-2 text-sm font-semibold text-slate-900">
        <Icon name="translate" size={18} className="text-blue-700" />
        {label}
      </span>
      <select
        name="language"
        defaultValue={reportLanguage(locale)}
        className="min-w-48 cursor-pointer rounded-[2px] border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 hover:border-slate-500 sm:text-sm"
      >
        {REPORT_LANGUAGES.map(({ code, name }) => (
          <option key={code} value={code} lang={code}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
}
