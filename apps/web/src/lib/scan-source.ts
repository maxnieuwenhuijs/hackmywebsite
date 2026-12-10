// Where our scans come from, as a customer reads it: the name the address has in DNS, such as
// scan01.hackmywebsite.ai, with the address itself behind it, because a firewall needs the number.
// The name is the reverse DNS that staff set on the range (EgressPool.ptr).

/** A range our scans come from, and the name it has in DNS. */
export type ScanSource = { range: string; name: string | null };

/** A range the way a customer reads it: one single address has no "/32" behind it. */
export function rangeText(range: string): string {
  return range.trim().replace(/\/32$/, "");
}

/** How many addresses a range holds: 1 for a single one. */
export function addressCount(range: string): number {
  const prefix = Number(range.trim().split("/")[1] ?? 32);
  return Number.isInteger(prefix) && prefix >= 0 && prefix <= 32 ? 2 ** (32 - prefix) : 1;
}

/** In one line of text: "scan01.hackmywebsite.ai (95.211.87.72)", or the range alone while it has no name. */
export function scanSourceText({ range, name }: ScanSource): string {
  return name ? `${name} (${rangeText(range)})` : rangeText(range);
}
