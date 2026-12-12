"use client";

import { useEffect, useRef } from "react";
import { usePathname, useRouter } from "next/navigation";
import { LOCALE_COOKIE, isLocale, prefixLocale, splitLocalePath, type Locale } from "@/i18n/config";

// Keeps the layout in the language of the page.
//
// The root layout (the footer, <html lang> and the messages of the client components) is shared by
// every page, so it is not rendered again when a visitor moves from one page to the next. Usually
// that is right, because the language stays the same. It changes in one case: from a language
// address ("/nl/guides/...") to a page without one ("/start"), for a visitor whose own language is
// another, and back. The new page then arrives in the right language inside a layout that is
// still in the old one. This component sees that and asks the server for the whole page once.
//
// `shown` is the language the layout was rendered in and `visitor` the visitor's own (cookie, else
// browser, else English), both as the server saw them at that moment. The cookie is read again
// here, because the visitor may have picked a language in another tab since.
export function LocaleSync({ shown, visitor }: { shown: Locale; visitor: Locale }) {
  const pathname = usePathname();
  const router = useRouter();
  const asked = useRef<string | null>(null);

  useEffect(() => {
    const cookie = new RegExp(`(?:^|;\\s*)${LOCALE_COOKIE}=([^;]+)`).exec(document.cookie)?.[1];
    // prefixLocale: an address with a language in front that does not exist is shown in that language too.
    const expected = splitLocalePath(pathname).locale ?? prefixLocale(pathname) ?? (isLocale(cookie) ? cookie : visitor);
    if (expected === shown) {
      asked.current = null;
      return;
    }
    // Once per page: if the server disagrees with this reading, do not ask again and again.
    if (asked.current === pathname) return;
    asked.current = pathname;
    router.refresh();
  }, [pathname, shown, visitor, router]);

  return null;
}
