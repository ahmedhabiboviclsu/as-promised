import test from 'node:test';
import assert from 'node:assert/strict';
import { pngDocument, PNG_STANDARD_URL } from '../src/png.js';
import { prepare, validate } from '../src/engine.js';

// Oracle written from the standard's prose, not from its table: color type is a sum of
// 1 (palette), 2 (color), 4 (alpha). Palette images are limited to depths up to 8 and
// color/alpha images to depths of at least 8. Only plain grayscale takes every depth.
function oracle(colorType, bitDepth) {
  const validTypes = [0, 2, 3, 4, 6];
  const validDepths = [1, 2, 4, 8, 16];
  if (!validTypes.includes(colorType) || !validDepths.includes(bitDepth)) return 'rejected';
  const palette = (colorType & 1) !== 0;
  const colorOrAlpha = (colorType & (2 | 4)) !== 0;
  if (palette) return bitDepth <= 8 ? 'allowed' : 'rejected';
  if (colorOrAlpha) return bitDepth >= 8 ? 'allowed' : 'rejected';
  return 'allowed';
}

test('standard URL points at PNG 1.0 (RFC 2083)', () => {
  assert.match(PNG_STANDARD_URL, /^https:\/\/www\.rfc-editor\.org\/rfc\/rfc2083/);
});

test('imported book is valid and has exactly 25 rules', () => {
  const doc = pngDocument();
  assert.deepEqual(validate(doc), []);
  assert.equal(doc.book.rules.length, 25);
});

test('all 25 decisions agree with the independent oracle', () => {
  const engine = prepare(pngDocument());
  let n = 0, allowed = 0;
  for (const ct of ['0', '2', '3', '4', '6']) {
    for (const bd of ['1', '2', '4', '8', '16']) {
      const r = engine.evaluate({ color_type: ct, bit_depth: bd });
      assert.equal(r.outcome, 'decision', `${ct}/${bd}`);
      assert.equal(r.decision, oracle(Number(ct), Number(bd)), `color type ${ct}, bit depth ${bd}`);
      assert.equal(r.citations.length, 1);
      assert.ok(r.citations[0].source.startsWith(ct + ' '), 'cited row of the standard table');
      n++; if (r.decision === 'allowed') allowed++;
    }
  }
  assert.equal(n, 25);
  assert.equal(allowed, 15); // 5 + 2 + 4 + 2 + 2 legal combinations in the standard
});

test('rule source text is the standard table row', () => {
  const doc = pngDocument();
  const rule = doc.book.rules.find((r) => r.when.color_type === '3');
  assert.equal(rule.source, '3 1,2,4,8 Each pixel is a palette index; a PLTE chunk must appear.');
});
