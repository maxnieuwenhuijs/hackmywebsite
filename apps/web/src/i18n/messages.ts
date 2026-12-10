import type { Locale } from "./config";
import { withFallback, type Messages } from "./translator";
import en from "../../messages/en.json";
import de from "../../messages/de.json";
import fr from "../../messages/fr.json";
import nl from "../../messages/nl.json";
import es from "../../messages/es.json";
import it from "../../messages/it.json";
import pt from "../../messages/pt.json";
import pl from "../../messages/pl.json";
import bg from "../../messages/bg.json";
import cs from "../../messages/cs.json";
import da from "../../messages/da.json";
import el from "../../messages/el.json";
import et from "../../messages/et.json";
import fi from "../../messages/fi.json";
import hr from "../../messages/hr.json";
import hu from "../../messages/hu.json";
import lv from "../../messages/lv.json";
import lt from "../../messages/lt.json";
import nb from "../../messages/nb.json";
import ro from "../../messages/ro.json";
import sk from "../../messages/sk.json";
import sl from "../../messages/sl.json";
import sv from "../../messages/sv.json";
import uk from "../../messages/uk.json";
import ja from "../../messages/ja.json";
import ko from "../../messages/ko.json";
import tr from "../../messages/tr.json";
import ru from "../../messages/ru.json";
import zh from "../../messages/zh.json";
import hi from "../../messages/hi.json";
import ar from "../../messages/ar.json";

const RAW: Record<Locale, Messages> = { en, de, fr, nl, es, it, pt, pl, bg, cs, da, el, et, fi, hr, hu, lv, lt, nb, ro, sk, sl, sv, uk, ja, ko, tr, ru, zh, hi, ar } as Record<Locale, Messages>;
const merged = new Map<Locale, Messages>();

export const englishMessages: Messages = RAW.en;

/** Every key of English, with the locale's own text where it has one. */
export function messagesFor(locale: Locale): Messages {
  let out = merged.get(locale);
  if (!out) {
    out = locale === "en" ? RAW.en : withFallback(RAW[locale] || {}, RAW.en);
    if (process.env.NODE_ENV === "production") merged.set(locale, out);
  }
  return out;
}

/**
 * The text a language has of its own at a key ("guides.items.firstTest.title"): null when its file
 * has nothing there or repeats the English. This is how a page tells a translation from a fallback.
 */
export function ownText(locale: Locale, key: string): string | null {
  const at = (messages: Messages): string | null => {
    let node: Messages | string | undefined = messages;
    for (const part of key.split(".")) node = node && typeof node === "object" ? node[part] : undefined;
    return typeof node === "string" ? node : null;
  };
  const english = at(RAW.en);
  if (locale === "en") return english;
  const own = at(RAW[locale] || {});
  return own !== null && english !== null && own !== english ? own : null;
}
