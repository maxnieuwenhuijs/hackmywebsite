"use client";

import { useEffect, useState } from "react";

// The hidden field of the sign-in form that says where this browser came from (src/lib/signup-origin.ts).
//
// The server works the origin out from the request that first showed this page: an advertisement in the
// address of the page that led here, another site, or nothing. A later render of the same page no longer
// has that request: the page is asked for again when its language changes, and after a typing mistake in
// the address. So the first origin this document saw is kept here, in the memory of the page and nowhere
// else: no cookie, no storage, gone with the tab or a reload.
//
// An origin that names something (an advertisement, a site) is not replaced by a later "direct" one.

type Holder = Window & { hmwSignInOrigin?: string };

const names = (origin: string | null | undefined): origin is string => Boolean(origin) && !String(origin).startsWith("c=direct");

export function OriginField({ value }: { value: string | null }) {
  const [kept, setKept] = useState<string | null>(null);

  useEffect(() => {
    const page = window as Holder;
    if (value && !names(page.hmwSignInOrigin)) page.hmwSignInOrigin = value;
    setKept(page.hmwSignInOrigin ?? null);
  }, [value]);

  // Before the page has woken up: what the server worked out, so the form works without scripts too.
  const shown = kept ?? value;
  return shown ? <input type="hidden" name="origin" value={shown} /> : null;
}
