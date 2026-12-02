// What happened to the delivery codes of one sealed report, as lines for the customer
// page: when a code was issued, when the report was opened with it, when it stopped
// working. Times, counts and network addresses only. A code, a link or a hash never
// comes near this module: the page selects none of them.
//
// No imports on purpose, so the unit tests load it without the app.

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

const PROBLEMS: Record<string, string> = {
  bundle_missing: "the stored report was not found, nothing was handed out",
  bundle_damaged: "the stored report failed its integrity check, nothing was handed out",
};

/** One line per thing that happened, oldest first. `codes` may come in any order. */
export function deliveryLog(codes: DeliveryCodeFacts[], now: Date): DeliveryLogLine[] {
  const lines: DeliveryLogLine[] = [];
  const ordered = [...codes].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  ordered.forEach((row, index) => {
    const code = index + 1;
    lines.push({ at: row.createdAt, kind: "issued", code, text: `Code ${code} issued`, ip: null });
    let lockedByWrongCodes = false;
    for (const event of row.events) {
      if (event.kind === "unlock") lines.push({ at: event.createdAt, kind: "opened", code, text: `Report opened with code ${code}`, ip: event.ip });
      else if (event.kind === "wrong_code") lines.push({ at: event.createdAt, kind: "wrong-code", code, text: `Wrong code entered on the link of code ${code}`, ip: event.ip });
      else if (event.kind === "locked") {
        lockedByWrongCodes = true;
        lines.push({ at: event.createdAt, kind: "locked", code, text: `Code ${code} locked after too many wrong codes`, ip: event.ip });
      } else if (event.kind.startsWith("bundle_")) {
        lines.push({ at: event.createdAt, kind: "problem", code, text: `Code ${code} was correct, but ${PROBLEMS[event.kind] ?? "the stored report could not be read"}`, ip: event.ip });
      }
    }
    // A code is locked in two ways only: by wrong codes (its own line above) or by a newer code.
    if (row.lockedAt && !lockedByWrongCodes) {
      lines.push({ at: row.lockedAt, kind: "replaced", code, text: `Code ${code} stopped working: a new code was issued`, ip: null });
    } else if (!row.lockedAt && row.expiresAt.getTime() <= now.getTime()) {
      lines.push({ at: row.expiresAt, kind: "expired", code, text: `Code ${code} expired`, ip: null });
    }
  });
  // Stable for equal times: a code is issued before anything happens to it.
  return lines
    .map((line, position) => ({ line, position }))
    .sort((a, b) => a.line.at.getTime() - b.line.at.getTime() || a.position - b.position)
    .map(({ line }) => line);
}

/** "3 times opened, 1 wrong code": the log in one phrase, for the summary line. */
export function deliveryLogSummary(lines: DeliveryLogLine[]): string {
  const count = (kind: DeliveryLogKind) => lines.filter((line) => line.kind === kind).length;
  const issued = count("issued");
  const opened = count("opened");
  const wrong = count("wrong-code");
  const parts = [`${issued} ${issued === 1 ? "code" : "codes"} issued`, opened === 0 ? "never opened" : `opened ${opened} ${opened === 1 ? "time" : "times"}`];
  if (wrong > 0) parts.push(`${wrong} wrong ${wrong === 1 ? "code" : "codes"}`);
  if (count("locked") > 0) parts.push("locked once or more");
  return parts.join(", ");
}
