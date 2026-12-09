// What happened to the delivery codes of one sealed report, as lines for the customer
// page: when a code was issued, when the report was opened with it, when it stopped
// working. Times, counts and network addresses only. A code, a link or a hash never
// comes near this module: the page selects none of them.
//
// No imports on purpose, so the unit tests load it without the app. The page passes its
// translator (messages: admin.deliveryLog) as `words`; without it the lines are in English.

export type DeliveryCodeFacts = {
  createdAt: Date;
  expiresAt: Date;
  lockedAt: Date | null;
  events: Array<{ kind: string; ip: string | null; createdAt: Date }>;
};

export type DeliveryLogKind = "issued" | "opened" | "wrong-code" | "locked" | "replaced" | "expired" | "problem";

export type DeliveryLogLine = {
  at: Date;
  kind: DeliveryLogKind;
  /** Which code of this report, counted from the oldest one that is still stored. */
  code: number;
  text: string;
  /** The network address the request came from, when one was recorded. */
  ip: string | null;
};

/** A translator of the admin.deliveryLog messages. A code number goes in as text; a count is a number, for the plural. */
export type DeliveryLogWords = (key: string, values?: Record<string, string | number>) => string;

const PROBLEMS: Record<string, string> = {
  bundle_missing: "the stored report was not found, nothing was handed out",
  bundle_damaged: "the stored report failed its integrity check, nothing was handed out",
};

const ENGLISH: Record<string, (values: Record<string, string | number>) => string> = {
  issued: ({ code }) => `Code ${code} issued`,
  opened: ({ code }) => `Report opened with code ${code}`,
  wrongCode: ({ code }) => `Wrong code entered on the link of code ${code}`,
  locked: ({ code }) => `Code ${code} locked after too many wrong codes`,
  "problem.bundle_missing": ({ code }) => `Code ${code} was correct, but ${PROBLEMS.bundle_missing}`,
  "problem.bundle_damaged": ({ code }) => `Code ${code} was correct, but ${PROBLEMS.bundle_damaged}`,
  "problem.other": ({ code }) => `Code ${code} was correct, but the stored report could not be read`,
  replaced: ({ code }) => `Code ${code} stopped working: a new code was issued`,
  expired: ({ code }) => `Code ${code} expired`,
  "summary.issued": ({ count }) => `${count} ${count === 1 ? "code" : "codes"} issued`,
  "summary.neverOpened": () => "never opened",
  "summary.opened": ({ count }) => `opened ${count} ${count === 1 ? "time" : "times"}`,
  "summary.wrong": ({ count }) => `${count} wrong ${count === 1 ? "code" : "codes"}`,
  "summary.locked": () => "locked once or more",
};

const english: DeliveryLogWords = (key, values = {}) => ENGLISH[key]?.(values) ?? key;

/** One line per thing that happened, oldest first. `codes` may come in any order. */
export function deliveryLog(codes: DeliveryCodeFacts[], now: Date, words: DeliveryLogWords = english): DeliveryLogLine[] {
  const lines: DeliveryLogLine[] = [];
  const ordered = [...codes].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  ordered.forEach((row, index) => {
    const code = index + 1;
    const values = { code: String(code) };
    lines.push({ at: row.createdAt, kind: "issued", code, text: words("issued", values), ip: null });
    let lockedByWrongCodes = false;
    for (const event of row.events) {
      if (event.kind === "unlock") lines.push({ at: event.createdAt, kind: "opened", code, text: words("opened", values), ip: event.ip });
      else if (event.kind === "wrong_code") lines.push({ at: event.createdAt, kind: "wrong-code", code, text: words("wrongCode", values), ip: event.ip });
      else if (event.kind === "locked") {
        lockedByWrongCodes = true;
        lines.push({ at: event.createdAt, kind: "locked", code, text: words("locked", values), ip: event.ip });
      } else if (event.kind.startsWith("bundle_")) {
        const problem = Object.hasOwn(PROBLEMS, event.kind) ? `problem.${event.kind}` : "problem.other";
        lines.push({ at: event.createdAt, kind: "problem", code, text: words(problem, values), ip: event.ip });
      }
    }
    // A code is locked in two ways only: by wrong codes (its own line above) or by a newer code.
    if (row.lockedAt && !lockedByWrongCodes) {
      lines.push({ at: row.lockedAt, kind: "replaced", code, text: words("replaced", values), ip: null });
    } else if (!row.lockedAt && row.expiresAt.getTime() <= now.getTime()) {
      lines.push({ at: row.expiresAt, kind: "expired", code, text: words("expired", values), ip: null });
    }
  });
  // Stable for equal times: a code is issued before anything happens to it.
  return lines
    .map((line, position) => ({ line, position }))
    .sort((a, b) => a.line.at.getTime() - b.line.at.getTime() || a.position - b.position)
    .map(({ line }) => line);
}

/** "3 times opened, 1 wrong code": the log in one phrase, for the summary line. */
export function deliveryLogSummary(lines: DeliveryLogLine[], words: DeliveryLogWords = english): string {
  const count = (kind: DeliveryLogKind) => lines.filter((line) => line.kind === kind).length;
  const issued = count("issued");
  const opened = count("opened");
  const wrong = count("wrong-code");
  const parts = [
    words("summary.issued", { count: issued }),
    opened === 0 ? words("summary.neverOpened") : words("summary.opened", { count: opened }),
  ];
  if (wrong > 0) parts.push(words("summary.wrong", { count: wrong }));
  if (count("locked") > 0) parts.push(words("summary.locked"));
  return parts.join(", ");
}
