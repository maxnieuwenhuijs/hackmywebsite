"use client";

import { useEffect, useId, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CircleFlag } from "react-circle-flags";
import { LANGUAGES, LOCALE_COOKIE, isLocale, isLocalizedPath, localePath, splitLocalePath } from "@/i18n/config";
import { rememberLocale } from "@/i18n/actions";
import { useLocale, useT } from "@/i18n/client";
import { FLAGS_URL } from "@/lib/site-assets";

// The language picker: a round flag (our own file, public/flags) and the three-letter code; the open list has a search
// field (code or native name) and shows each language's own name. Choosing a language sets
// the hmw-locale cookie for a year. On a page that has an address per language (the homepage, the
// sample report, the guides: see src/i18n/config.ts) it then goes to the address of the chosen
// language; everywhere else it refreshes the page in place and the URL does not change.
export function LanguagePicker({ className = "" }: { className?: string }) {
  const locale = useLocale();
  const t = useT("languagePicker");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [pending, startTransition] = useTransition();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const listId = useId();
  const current = LANGUAGES.find((language) => language.locale === locale) || LANGUAGES[0];

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [...LANGUAGES];
    return LANGUAGES.filter(
      (l) => l.code.toLowerCase().includes(q) || l.name.toLowerCase().includes(q) || l.locale === q,
    );
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (root.current && !root.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    search.current?.focus();
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [open]);

  useEffect(() => {
    document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [active, listId]);

  function close() {
    setOpen(false);
    setQuery("");
    button.current?.focus();
  }

  function choose(next: string) {
    close();
    if (next === locale) return;
    document.cookie = `${LOCALE_COOKIE}=${next}; path=/; max-age=31536000; samesite=lax`;
    startTransition(async () => {
      await rememberLocale(next);
      // The address the visitor sees, not the page behind it: "/nl/guides/x" is the guide "/guides/x".
      const here = splitLocalePath(window.location.pathname);
      const target = isLocale(next) && isLocalizedPath(here.path) ? localePath(next, here.path) : window.location.pathname;
      if (target !== window.location.pathname) {
        // A whole page load: the layout around the page is shared by all languages and would stay
        // in the old one. A language without its own text for this page is sent on to the English
        // address by the page itself (src/i18n/page.ts), and the cookie set above still applies there.
        window.location.assign(`${target}${window.location.search}${window.location.hash}`);
        return;
      }
      router.refresh();
    });
  }

  function toggle() {
    if (open) return close();
    setQuery("");
    setActive(Math.max(0, LANGUAGES.indexOf(current)));
    setOpen(true);
  }

  function onKey(event: React.KeyboardEvent) {
    const last = shown.length - 1;
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((i) => (i >= last ? 0 : i + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((i) => (i <= 0 ? last : i - 1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (shown[active]) choose(shown[active].locale);
    } else if (event.key === "Tab") {
      setOpen(false);
      setQuery("");
    }
  }

  return (
    <div ref={root} className={`relative ${className}`} data-language-picker>
      <button
        ref={button}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={t("label", { language: current.name })}
        onClick={toggle}
        onKeyDown={(event) => {
          if (!open && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
            event.preventDefault();
            toggle();
          }
        }}
        className={`inline-flex items-center gap-1.5 rounded-[2px] border border-slate-200 bg-white px-2 py-1.5 font-mono text-[11px] tracking-[0.08em] text-slate-700 hover:border-slate-400 ${pending ? "opacity-60" : ""}`}
      >
        <CircleFlag countryCode={current.flag} cdnUrl={FLAGS_URL} height={14} width={14} className="h-3.5 w-3.5" alt="" />
        {current.code}
      </button>
      {open ? (
        <div className="absolute end-0 z-[60] mt-1 w-60 rounded-[2px] border border-slate-200 bg-white shadow-[0_12px_30px_-18px_rgba(15,23,42,0.35)]">
          <div className="border-b border-slate-200 p-2">
            <input
              ref={search}
              type="search"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setActive(0);
              }}
              onKeyDown={onKey}
              role="combobox"
              aria-expanded="true"
              aria-controls={listId}
              aria-activedescendant={shown[active] ? `${listId}-${active}` : undefined}
              aria-label={t("search")}
              placeholder={t("search")}
              className="w-full rounded-[2px] border border-slate-200 px-2 py-1.5 text-sm text-slate-900 outline-none focus:border-slate-400"
            />
          </div>
          <ul id={listId} role="listbox" aria-label={t("list")} className="max-h-72 overflow-y-auto py-1">
            {shown.length === 0 ? <li className="px-3 py-2 text-sm text-slate-500">{t("none")}</li> : null}
            {shown.map((language, index) => {
              const selected = language.locale === locale;
              return (
                <li
                  key={language.locale}
                  id={`${listId}-${index}`}
                  role="option"
                  aria-selected={selected}
                  lang={language.locale}
                  data-locale={language.locale}
                  onClick={() => choose(language.locale)}
                  onMouseEnter={() => setActive(index)}
                  className={`flex cursor-pointer items-center gap-2.5 px-3 py-2 text-sm ${index === active ? "bg-slate-50" : ""} ${
                    selected ? "text-blue-700" : "text-slate-700"
                  }`}
                >
                  <CircleFlag countryCode={language.flag} cdnUrl={FLAGS_URL} height={16} width={16} className="h-4 w-4 shrink-0" alt="" />
                  <span className="w-9 font-mono text-[11px] tracking-[0.08em] text-slate-500">{language.code}</span>
                  <span className="truncate">{language.name}</span>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
