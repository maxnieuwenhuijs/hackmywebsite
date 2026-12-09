import { encode } from "uqr";

// QR codes drawn on our own server, as one SVG path. The staff authenticator setup uses it: that code
// carries the TOTP secret, so it must never be sent to an outside QR service.

/** The light margin around a code that the QR standard asks for, so a phone camera finds its edges. */
export const QR_QUIET_ZONE = 4;

/** The dark modules of a QR code for `text`, row by row, without the quiet zone. */
export function qrModules(text: string): boolean[][] {
  // Error correction M: still readable with a glare stripe across a laptop screen.
  return encode(text, { ecc: "M", border: 0 }).data;
}

/** One SVG path that fills every dark module: a rectangle for each run of dark modules in a row. */
export function qrPath(modules: boolean[][]): string {
  let path = "";
  modules.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      if (!row[x]) {
        x += 1;
        continue;
      }
      const start = x;
      while (x < row.length && row[x]) x += 1;
      path += `M${start} ${y}h${x - start}v1h-${x - start}z`;
    }
  });
  return path;
}
