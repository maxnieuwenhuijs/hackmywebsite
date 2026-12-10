"use client";

import Link from "next/link";
import { useTransition, type MouseEvent, type ReactNode } from "react";
import { markNotificationRead, openNotification } from "@/app/(portal)/notifications/actions";

/**
 * One notification in a list. Opening an unread one marks it as read, so the bell counts one
 * less, and then goes where it points. It stays a plain link to that page: it works without
 * scripts, and it opens in a new tab like any other link (then it is marked and the list stays).
 */
export function NotificationLink({ id, href, unread, className = "", children }: { id: string; href: string; unread: boolean; className?: string; children: ReactNode }) {
  const [pending, startTransition] = useTransition();

  function onClick(event: MouseEvent<HTMLAnchorElement>) {
    if (!unread || pending || event.defaultPrevented) return;
    const sameTab = event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
    if (!sameTab) {
      startTransition(async () => markNotificationRead(id));
      return;
    }
    event.preventDefault();
    startTransition(async () => openNotification(id));
  }

  return (
    <Link
      href={href}
      data-notification={unread ? "unread" : "read"}
      aria-busy={pending || undefined}
      className={`${className} ${pending ? "opacity-60" : ""}`}
      onClick={onClick}
      // A click with the wheel opens a new tab and is no "click" for the browser.
      onAuxClick={(event) => {
        if (unread && !pending && event.button === 1) startTransition(async () => markNotificationRead(id));
      }}
    >
      {children}
    </Link>
  );
}
