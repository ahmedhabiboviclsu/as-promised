import { readFileSync } from 'node:fs';
import { importMatrix } from './matrix.js';

/** Public PNG 1.0 standard (RFC 2083), section 4.1.1 IHDR, "The allowed combinations are:" table. */
export const PNG_STANDARD_URL = 'https://www.rfc-editor.org/rfc/rfc2083#section-4.1.1';
/** Same specification as the W3C Recommendation of 1 October 1996. */
export const PNG_W3C_URL = 'https://www.w3.org/TR/REC-png-961001';

export const PNG_FIXTURE = new URL('../fixtures/png-1.0-ihdr.csv', import.meta.url);

/**
 * Import the bundled PNG 1.0 color-type x bit-depth matrix (5 x 5 = 25 decisions).
 * Source text per row is the standard's table row with whitespace collapsed.
 */
export function pngDocument() {
  const r = importMatrix(readFileSync(PNG_FIXTURE, 'utf8'), { name: 'png-1.0-ihdr' });
  if (!r.ok) throw new Error('bundled PNG fixture failed to import: ' + JSON.stringify(r.diagnostics));
  return r.document;
}
