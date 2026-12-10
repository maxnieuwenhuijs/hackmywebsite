import { redirect } from "next/navigation";
import { hasOwnText } from "@/lib/page-languages";
import { getAddressLocale } from "./server";

/**
 * For the pages that have an address per language: call it first, with the page's own path
 * ("/guides/<slug>"). A language address whose language has no text of its own for this page
 * ("/de/guides/<slug>" while the guide is not in German) leads on to the English address, so the
 * English text is never served as if it were a translation. Temporary on purpose: the address
 * starts to work by itself once the text is translated.
 */
export async function leaveAddressWithoutText(path: string): Promise<void> {
  const locale = await getAddressLocale();
  if (locale && !hasOwnText(locale, path)) redirect(path);
}
