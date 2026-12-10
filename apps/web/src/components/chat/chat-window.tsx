"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { Icon } from "@/components/icon";
import { useLocale, useT } from "@/i18n/client";
import { CHAT_HISTORY, CHAT_QUESTION_CHARS, CONTACT_EMAIL, CONTACT_HREF, answerLines, type ChatAnswer } from "@/lib/chat-shared";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";

export type ChatWindowProps = {
  open: boolean;
  /** False when the server has no key to answer with: the window then offers the mail button only. */
  available: boolean;
  /** Opened in the portal: offers the question about the customer's own test. */
  customer: boolean;
  onClose: () => void;
};

type Entry = { role: "user" | "assistant"; content: string; mail?: boolean };
/** Why there is no answer: not working, too fast, or enough for today. */
type Problem = "unavailable" | "wait" | "limit";

const PROBLEM_ICONS: Record<Problem, string> = { unavailable: "cloud_off", wait: "hourglass_top", limit: "event_busy" };

// The questions to pick from, one per subject (chat.suggest in the message files).
const SUGGESTIONS = [
  ["price", "sell"],
  ["how", "radar"],
  ["domain", "verified_user"],
  ["allowed", "gavel"],
  ["report", "description"],
  ["refund", "account_balance_wallet"],
] as const;

const ICON_BUTTON = "inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[2px] text-slate-500 hover:bg-slate-100 hover:text-slate-900";

/** A retry after more than this is not "wait a minute" but "enough for today". */
const SHORT_WAIT_SECONDS = 120;

/** The way out that is always there, blue when it is the next step. The address is on it for whoever has no mail program here. */
function MailButton({ label, next }: { label: string; next: boolean }) {
  return (
    <a className={`${next ? BTN_PRIMARY : BTN_SECONDARY} w-full px-4 py-2.5 text-sm`} href={CONTACT_HREF}>
      <Icon name="mail" size={18} className={`shrink-0 ${next ? "" : "text-blue-700"}`} />
      <span className="flex min-w-0 flex-wrap items-baseline justify-center gap-x-2">
        <span className="font-medium">{label}</span>
        <bdi dir="ltr" className={`text-xs ${next ? "" : "text-slate-500"}`}>
          {CONTACT_EMAIL}
        </bdi>
      </span>
    </a>
  );
}

/** An answer as short lines, each point with an icon in front. */
function Answer({ text, onFollow }: { text: string; onFollow: () => void }) {
  return (
    <div dir="auto" className="grid gap-1.5">
      {answerLines(text).map((line, index) => (
        <p key={index} className="flex items-start gap-1.5">
          {line.mark === "-" ? <Icon name="fiber_manual_record" size={10} className="mt-[7px] shrink-0 text-blue-700" /> : null}
          {line.mark && line.mark !== "-" ? <span className="shrink-0 font-medium text-blue-700">{line.mark}.</span> : null}
          <span className="min-w-0 break-words">
            {line.parts.map((part, at) => {
              if (!part.href) return part.text;
              const className = "text-blue-700 underline underline-offset-2 hover:text-blue-900";
              return part.href === CONTACT_HREF ? (
                <a key={at} className={className} href={part.href}>
                  {part.text}
                </a>
              ) : (
                <Link key={at} className={className} href={part.href} onClick={onFollow}>
                  {part.text}
                </Link>
              );
            })}
          </span>
        </p>
      ))}
    </div>
  );
}

/** The chat window: a panel in the corner, the whole screen on a phone. */
export function ChatWindow({ open, available, customer, onClose }: ChatWindowProps) {
  const t = useT("chat");
  const locale = useLocale();
  const titleId = useId();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [draft, setDraft] = useState("");
  const [waiting, setWaiting] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const panel = useRef<HTMLElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const request = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!open) return;
    // On a touch screen the keyboard would cover the questions to pick from.
    if (input.current && window.matchMedia("(pointer: fine)").matches) input.current.focus();
    else panel.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight });
  }, [entries, waiting, problem]);

  useEffect(() => () => request.current?.abort(), []);

  async function ask(text: string) {
    const question = text.trim();
    if (!question || waiting) {
      input.current?.focus();
      return;
    }
    const asked: Entry[] = [...entries, { role: "user", content: question }];
    setEntries(asked);
    setDraft("");
    setProblem(null);
    setWaiting(true);
    const controller = new AbortController();
    request.current = controller;

    // Without an answer the question goes back where it was typed, so it can be sent again.
    const fail = (reason: Problem) => {
      setEntries(entries);
      setDraft((typed) => typed || question);
      setProblem(reason);
    };
    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ locale, messages: asked.slice(-CHAT_HISTORY).map(({ role, content }) => ({ role, content })) }),
        signal: controller.signal,
      });
      if (response.ok) {
        const answer = (await response.json()) as ChatAnswer;
        setEntries([...asked, { role: "assistant", content: answer.text || t("unknown"), mail: answer.mail }]);
      } else if (response.status === 429) {
        fail(Number(response.headers.get("Retry-After")) > SHORT_WAIT_SECONDS ? "limit" : "wait");
      } else {
        fail("unavailable");
      }
    } catch {
      if (!controller.signal.aborted) fail("unavailable");
    }
    if (!controller.signal.aborted) setWaiting(false);
  }

  function startOver() {
    request.current?.abort();
    setEntries([]);
    setDraft("");
    setProblem(null);
    setWaiting(false);
    input.current?.focus();
  }

  /** A link in an answer opens its page behind the window. On a phone the window is in front of it. */
  function followed() {
    if (!window.matchMedia("(min-width: 40rem)").matches) onClose();
  }

  const shown = available ? problem : "unavailable";
  const suggestions = customer ? [["mine", "monitoring"] as const, ...SUGGESTIONS] : SUGGESTIONS;
  return (
    <section
      ref={panel}
      role="dialog"
      aria-labelledby={titleId}
      hidden={!open}
      tabIndex={-1}
      // The size of the screen on a phone, and not inset-0: on a page that is too wide for it that is the width of the page.
      className={`fixed start-0 top-0 z-[70] flex h-dvh max-h-full w-screen max-w-full flex-col bg-white outline-none sm:start-auto sm:end-4 sm:top-auto sm:bottom-4 sm:w-[24rem] sm:rounded-[2px] sm:border sm:border-slate-200 sm:shadow-[0_24px_60px_-20px_rgba(15,23,42,0.35)] print:hidden ${
        available ? "sm:h-[min(38rem,calc(100dvh-2rem))]" : "sm:h-auto"
      }`}
    >
      <header className="flex items-center gap-3 border-b border-slate-200 px-4 py-3">
        <Icon name="forum" size={22} className="shrink-0 text-blue-700" />
        <div className="min-w-0 flex-1">
          <h2 id={titleId} className="text-sm font-semibold text-slate-900">
            {t("title")}
          </h2>
          {available ? (
            <p className="flex items-center gap-1 text-xs text-slate-500">
              <Icon name="smart_toy" size={14} />
              {t("assistant")}
            </p>
          ) : null}
        </div>
        {entries.length > 0 ? (
          <button type="button" className={ICON_BUTTON} aria-label={t("restart")} title={t("restart")} onClick={startOver}>
            <Icon name="restart_alt" size={20} />
          </button>
        ) : null}
        <button type="button" className={ICON_BUTTON} aria-label={t("close")} title={t("close")} onClick={onClose}>
          <Icon name="close" size={20} />
        </button>
      </header>

      <div ref={log} role="log" className="flex-1 space-y-3 overflow-y-auto overscroll-contain bg-slate-50 p-4 text-sm leading-6 text-slate-700">
        {available && entries.length === 0 ? (
          <>
            <p>{t("intro")}</p>
            <ul className="grid gap-2">
              {suggestions.map(([key, icon]) => (
                <li key={key}>
                  <button
                    type="button"
                    className="flex w-full items-center gap-2.5 rounded-[2px] border border-slate-200 bg-white px-3 py-2 text-start leading-5 hover:border-slate-400 hover:text-slate-900"
                    onClick={() => ask(t(`suggest.${key}`))}
                  >
                    <Icon name={icon} size={18} className="shrink-0 text-blue-700" />
                    {t(`suggest.${key}`)}
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : null}
        {entries.map((entry, index) =>
          entry.role === "user" ? (
            <div key={index} className="ms-auto w-fit max-w-[85%] rounded-[2px] bg-blue-600 px-3 py-2 text-white">
              <p dir="auto" className="whitespace-pre-wrap break-words">
                {entry.content}
              </p>
            </div>
          ) : (
            <div key={index} className="me-auto w-fit max-w-[95%] rounded-[2px] border border-slate-200 bg-white px-3 py-2">
              <Answer text={entry.content} onFollow={followed} />
            </div>
          ),
        )}
        {waiting ? (
          <p role="status" className="flex items-center gap-2 text-slate-500">
            <Icon name="more_horiz" size={20} className="animate-pulse text-blue-700" />
            {t("thinking")}
          </p>
        ) : null}
        {shown ? (
          <p role="alert" className="flex items-start gap-2 rounded-[2px] border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900">
            <Icon name={PROBLEM_ICONS[shown]} size={18} className="mt-[3px] shrink-0" />
            {t(`problem.${shown}`)}
          </p>
        ) : null}
      </div>

      <div className="grid gap-2.5 border-t border-slate-200 bg-white p-3">
        {available ? (
          <form
            className="flex items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void ask(draft);
            }}
          >
            <textarea
              ref={input}
              rows={1}
              value={draft}
              maxLength={CHAT_QUESTION_CHARS}
              dir="auto"
              aria-label={t("placeholder")}
              placeholder={t("placeholder")}
              className="field-sizing-content max-h-32 min-h-11 flex-1 resize-none rounded-[2px] border border-slate-300 bg-white px-3 py-2.5 text-base leading-6 text-slate-900 outline-none placeholder:text-slate-400 focus:border-blue-600 sm:text-sm"
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                // Enter sends and shift+Enter starts a new line. The Enter that closes a Japanese, Korean or Chinese word does neither.
                if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
                event.preventDefault();
                void ask(draft);
              }}
            />
            <button type="submit" className={`${BTN_PRIMARY} h-11 w-11 shrink-0`} aria-label={t("send")} title={t("send")} disabled={waiting}>
              <Icon name="send" size={20} className="rtl:-scale-x-100" />
            </button>
          </form>
        ) : null}
        <MailButton label={t("mail")} next={shown !== null || entries.at(-1)?.mail === true} />
        {available ? (
          <p className="flex items-center gap-1.5 text-[11px] leading-4 text-slate-500">
            <Icon name="info" size={14} className="shrink-0" />
            <span>
              {t("notice")}{" "}
              <Link className="underline underline-offset-2 hover:text-slate-900" href="/legal/privacy" onClick={followed}>
                {t("privacy")}
              </Link>
            </span>
          </p>
        ) : null}
      </div>
    </section>
  );
}
