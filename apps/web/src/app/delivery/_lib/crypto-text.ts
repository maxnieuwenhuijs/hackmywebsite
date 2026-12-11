import type { Translate } from "@/i18n/translator";
import { ReportCryptoError } from "./report-crypto";

/** The English messages of report-crypto.ts, and where each is translated (delivery.unlock.crypto). */
const CRYPTO_KEYS: Record<string, string> = {
  "This browser does not support WebCrypto. Use a current browser over HTTPS.": "unsupported",
  "The report data is malformed and could not be read.": "malformedData",
  "The report key is malformed and could not be read.": "malformedKey",
  "Wrong passphrase. The report was not decrypted.": "wrongPassphrase",
  "The download does not match the stored report (its SHA-256 differs). Nothing was opened. Try again.": "damaged",
  "This report was sealed to a different report key. Use the passphrase or recovery kit of the key it was sealed to.": "wrongKey",
  "The report failed its integrity check and was not opened. The stored bundle may be damaged.": "integrity",
  "This file is not a hackmywebsite.ai recovery kit.": "badKit",
  "This recovery kit has a newer format than this page understands.": "newerKit",
};

/** What went wrong with a key or a sealed report, in the visitor's language: `t` translates delivery.unlock. Null for any other error. */
export function cryptoText(error: unknown, t: Translate): string | null {
  const key = error instanceof ReportCryptoError ? CRYPTO_KEYS[error.message] : undefined;
  return key ? t(`crypto.${key}`) : null;
}
