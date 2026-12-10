"use client";

import { CONTACT_HREF } from "@/lib/chat-shared";
import { openChat } from "./chat-events";

/**
 * Opens the chat window. Underneath it is a link to our mail address: that is where it leads as
 * long as the JavaScript of the page has not run.
 */
export function ChatLink({
  children,
  className,
  label,
  customer = false,
}: {
  children: React.ReactNode;
  className?: string;
  /** What it does, for a screen reader, when the content is only an icon. */
  label?: string;
  /** In the portal: the visitor is signed in, so the window also offers the question about their own test. */
  customer?: boolean;
}) {
  return (
    <a
      className={className}
      href={CONTACT_HREF}
      role="button"
      aria-haspopup="dialog"
      aria-label={label}
      onClick={(event) => {
        event.preventDefault();
        openChat(customer);
      }}
      onKeyDown={(event) => {
        // A link only follows Enter. A button answers the space bar too.
        if (event.key !== " ") return;
        event.preventDefault();
        openChat(customer);
      }}
    >
      {children}
    </a>
  );
}
