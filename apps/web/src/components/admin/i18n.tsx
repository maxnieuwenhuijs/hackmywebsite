import { Fragment, type ReactNode } from "react";
import type { Translate, Values } from "@/i18n/translator";
import { humanize } from "./ui-format";

// Small helpers for the staff console texts (messages/*.json, namespace "admin"; English and
// Dutch only, every other locale falls back to English). Pure functions: server and client
// components both use them.

/** The translation of `key`, or null when neither the locale nor English has it. */
export function maybeT(t: Translate, key: string, values?: Values): string | null {
  const out = t(key, values);
  return out === key || out.endsWith(`.${key}`) ? null : out;
}

/**
 * A stored code in words: its translation under `group`, otherwise the code made readable.
 * A dot in the code becomes an underscore in the key ("payment.refund" -> "payment_refund").
 */
export function codeLabel(t: Translate, group: string, value: string): string {
  return maybeT(t, `${group}.${value.replaceAll(".", "_")}`) ?? humanize(value);
}

/** The messages of these ?ok= or ?error= codes for <FlashFromParams>: only known codes show a message. */
export function codeMessages(t: Translate, group: string, codes: readonly string[], values?: Values): Record<string, string> {
  return Object.fromEntries(codes.map((code) => [code, t(`${group}.${code}`, values)]));
}

const MARK = "\u0001";

type RichValue = ReactNode | Date;

/**
 * A translated sentence with React nodes in it. A placeholder whose value is a node (a link,
 * a code span) comes back as that node, where the translation puts it; the other values are
 * formatted as usual.
 */
export function rich(t: Translate, key: string, values: Record<string, RichValue>): ReactNode {
  const plain: Values = {};
  const nodes = new Map<string, ReactNode>();
  for (const [name, value] of Object.entries(values)) {
    if (value === null || value === undefined || typeof value === "string" || typeof value === "number" || typeof value === "boolean" || value instanceof Date) {
      plain[name] = value as Values[string];
    } else {
      nodes.set(name, value);
      plain[name] = `${MARK}${name}${MARK}`;
    }
  }
  const parts = t(key, plain).split(MARK);
  return (
    <>
      {parts.map((part, index) =>
        index % 2 === 1 && nodes.has(part) ? <Fragment key={index}>{nodes.get(part)}</Fragment> : part,
      )}
    </>
  );
}
