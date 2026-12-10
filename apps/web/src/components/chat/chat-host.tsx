"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState } from "react";
import { CONTACT_HREF } from "@/lib/chat-shared";
import { CHAT_FORGET, CHAT_OPEN } from "./chat-events";
import type { ChatWindowProps } from "./chat-window";

/** When the window itself cannot be loaded: the mail program, which is where the link leads without it. */
function MailInstead({ open, onClose }: ChatWindowProps) {
  useEffect(() => {
    if (!open) return;
    onClose();
    window.location.href = CONTACT_HREF;
  }, [open, onClose]);
  return null;
}

// Loaded on the first click: no page carries the window for visitors who never ask anything.
const ChatWindow = dynamic<ChatWindowProps>(
  () =>
    import("./chat-window").then(
      (module) => module.ChatWindow,
      () => MailInstead,
    ),
  { ssr: false },
);

/** The chat window, once for the whole site. `available` is false when the server has no key to answer with. */
export function ChatHost({ available }: { available: boolean }) {
  const [open, setOpen] = useState(false);
  // The window stays mounted once it was opened, so closing it does not lose the conversation.
  const [opened, setOpened] = useState(false);
  const [customer, setCustomer] = useState(false);
  const opener = useRef<HTMLElement | null>(null);

  const close = useCallback(() => {
    setOpen(false);
    opener.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const onOpen = (event: Event) => {
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setCustomer((event as CustomEvent<{ customer: boolean }>).detail.customer);
      setOpened(true);
      setOpen(true);
    };
    const onForget = () => {
      setOpen(false);
      setOpened(false);
    };
    window.addEventListener(CHAT_OPEN, onOpen);
    window.addEventListener(CHAT_FORGET, onForget);
    return () => {
      window.removeEventListener(CHAT_OPEN, onOpen);
      window.removeEventListener(CHAT_FORGET, onForget);
    };
  }, []);

  return opened ? <ChatWindow open={open} available={available} customer={customer} onClose={close} /> : null;
}
