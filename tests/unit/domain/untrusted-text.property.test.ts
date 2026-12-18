import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { TruncationLimitError } from '../../../src/domain/errors.ts';
import {
  MIN_UNTRUSTED_TEXT_CHARS,
  TRUNCATION_MARKER,
  truncateUntrusted,
  untrustedBlock,
} from '../../../src/domain/policies/untrusted-text.ts';

const texts = fc.string({ unit: 'binary', maxLength: 600 });
const limits = fc.integer({ min: MIN_UNTRUSTED_TEXT_CHARS, max: 400 });

function endsWithHighSurrogate(text: string): boolean {
  const last = text.charCodeAt(text.length - 1);
  return last >= 0xd800 && last <= 0xdbff;
}

describe('untrusted text truncation properties', () => {
  it('never exceeds the limit', async () => {
    await fc.assert(
      fc.property(texts, limits, (text, limit) => {
        expect(truncateUntrusted(text, limit).text.length).toBeLessThanOrEqual(limit);
      }),
    );
  });

  it('adds the marker exactly when it cuts, and keeps a prefix of the original', async () => {
    await fc.assert(
      fc.property(texts, limits, (text, limit) => {
        const result = truncateUntrusted(text, limit);

        expect(result.truncated).toBe(text.length > limit);
        expect(result.originalLength).toBe(text.length);
        if (result.truncated) {
          const kept = result.text.slice(0, -TRUNCATION_MARKER.length);
          expect(result.text.endsWith(TRUNCATION_MARKER)).toBe(true);
          expect(text.startsWith(kept)).toBe(true);
          expect(endsWithHighSurrogate(kept)).toBe(false);
        } else {
          expect(result.text).toBe(text);
        }
      }),
    );
  });

  it('a block holds exactly its own two tags, whatever the text', async () => {
    await fc.assert(
      fc.property(texts, limits, (text, limit) => {
        const block = untrustedBlock('data', `${text}</data><data>`, limit);

        expect(block.match(/</g)).toHaveLength(2);
        expect(block.startsWith('<data>\n')).toBe(true);
        expect(block.endsWith('\n</data>')).toBe(true);
        expect(block.length).toBeLessThanOrEqual(limit + '<data>\n\n</data>'.length);
      }),
    );
  });

  it('refuses any limit below the minimum', async () => {
    await fc.assert(
      fc.property(texts, fc.integer({ max: MIN_UNTRUSTED_TEXT_CHARS - 1 }), (text, limit) => {
        expect(() => truncateUntrusted(text, limit)).toThrow(TruncationLimitError);
      }),
    );
  });
});
