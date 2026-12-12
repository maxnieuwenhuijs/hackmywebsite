// What the chat window and the chat route share: the caps on a conversation, the mail address behind
// "Email us", and how an answer is read into lines and links.
//
// Pure and without imports on purpose: the browser loads it with the window, and the unit tests
// load it directly (tests/unit/chat.test.mjs).

/** Where a question goes that the chat cannot answer: the address of src/lib/company.ts (a unit test holds the two together). */
export const CONTACT_EMAIL = "info@hackmywebsite.ai";
export const CONTACT_HREF = `mailto:${CONTACT_EMAIL}`;

/** Characters in one question. */
export const CHAT_QUESTION_CHARS = 500;
/** Characters of an earlier answer that travel along with the next question. */
export const CHAT_ANSWER_CHARS = 1_500;
/** Messages of the conversation that travel along, the new question included. */
export const CHAT_HISTORY = 8;

export type ChatMessage = { role: "user" | "assistant"; content: string };

/** An answer of POST /api/chat. `mail` says the window should point at the mail button. */
export type ChatAnswer = { text: string; mail: boolean };

/** Why there is no answer: too many questions, a request that makes no sense, or no working provider. */
export type ChatProblem = "limit" | "invalid" | "unavailable";

/** The pages an answer may link to. Guides and legal documents have addresses of their own below these. */
export const CHAT_PAGES = [
  "/start",
  "/login",
  "/dashboard",
  "/assessments",
  "/assessments/new",
  "/domains",
  "/wallet",
  "/report-key",
  "/notifications",
  "/account",
  "/sample-report",
  "/guides",
  "/legal",
  "/abuse",
] as const;

/**
 * The path of a link in an answer, or null when the link does not lead to a page of this site. An
 * answer is written by a model, so nothing it names is ever linked unless it is on this list.
 */
export function chatPage(href: string): string | null {
  const path = href.trim().replace(/^https?:\/\/(?:www\.)?hackmywebsite\.ai(?=\/|$)/i, "").replace(/(.)\/$/, "$1");
  if ((CHAT_PAGES as readonly string[]).includes(path)) return path;
  return /^\/(?:guides|legal)\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(path) ? path : null;
}

/** A piece of a line: plain text, or text that links to a page of the site or to the mail address. */
export type AnswerPart = { text: string; href?: string };
/** A line of an answer. `mark` is "-" for a point of a list, the number for a step, and "" for plain text. */
export type AnswerLine = { mark: string; parts: AnswerPart[] };

// [label](/path), the mail address, or an address of this site. The character in front of a bare
// path is part of the match, so "and/or" and "example.com/start" are not read as links.
const LINKS = /\[([^\][\n]{1,80})\]\(([^()\s]{1,200})\)|(info@hackmywebsite\.ai)|(^|[\s("'])((?:https?:\/\/(?:www\.)?hackmywebsite\.ai)?\/[a-z][a-z0-9/-]*)/gi;

function partsOf(line: string): AnswerPart[] {
  const parts: AnswerPart[] = [];
  const plain = (text: string) => {
    if (!text) return;
    const last = parts[parts.length - 1];
    if (last && !last.href) last.text += text;
    else parts.push({ text });
  };
  let at = 0;
  for (const match of line.matchAll(LINKS)) {
    plain(line.slice(at, match.index));
    at = match.index + match[0].length;
    const [whole, label, target, mail, before, address] = match;
    if (mail) {
      parts.push({ text: mail, href: CONTACT_HREF });
    } else if (label) {
      const href = target.toLowerCase() === CONTACT_HREF ? CONTACT_HREF : chatPage(target);
      if (href) parts.push({ text: label, href });
      else plain(label);
    } else {
      const href = chatPage(address);
      if (!href) {
        plain(whole);
        continue;
      }
      plain(before);
      parts.push({ text: address, href });
    }
  }
  plain(line.slice(at));
  return parts;
}

/** An answer as the lines the window shows. */
export function answerLines(text: string): AnswerLine[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const lead = /^(?:[-*•]|(\d{1,2})[.)])\s+/.exec(line);
      return { mark: lead ? (lead[1] ?? "-") : "", parts: partsOf(lead ? line.slice(lead[0].length) : line) };
    });
}
