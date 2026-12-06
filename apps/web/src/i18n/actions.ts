"use server";

import { getSessionUser } from "@/lib/authz";
import { saveUserLocale } from "@/lib/user-locale";

/** The language picker calls this after setting the cookie: a signed-in account remembers the choice. */
export async function rememberLocale(locale: string): Promise<void> {
  try {
    const user = await getSessionUser();
    if (user?.id) await saveUserLocale(user.id, locale);
  } catch {
    // The cookie already holds the choice for this browser; the account learns it at the next sign-in.
  }
}
