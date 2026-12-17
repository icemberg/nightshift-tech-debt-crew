import { describe, expect, it } from 'vitest';

import { TruncationLimitError } from '../../../src/domain/errors.ts';
import {
  MIN_UNTRUSTED_TEXT_CHARS,
  TRUNCATION_MARKER,
  truncateUntrusted,
} from '../../../src/domain/policies/untrusted-text.ts';

const MAX = 120;

describe('truncateUntrusted', () => {
  it('keeps text shorter than the limit', () => {
    expect(truncateUntrusted('short', MAX)).toEqual({
      text: 'short',
      truncated: false,
      originalLength: 5,
    });
  });

  it('keeps text exactly at the limit', () => {
    const text = 'x'.repeat(MAX);

    expect(truncateUntrusted(text, MAX)).toMatchObject({ text, truncated: false });
  });

  it('cuts text one over the limit and ends it with the marker', () => {
    const result = truncateUntrusted('x'.repeat(MAX + 1), MAX);

    expect(result.truncated).toBe(true);
    expect(result.text).toHaveLength(MAX);
    expect(result.text.endsWith(TRUNCATION_MARKER)).toBe(true);
    expect(result.originalLength).toBe(MAX + 1);
  });

  it('works at the minimum limit', () => {
    const result = truncateUntrusted('x'.repeat(500), MIN_UNTRUSTED_TEXT_CHARS);

    expect(result.text).toHaveLength(MIN_UNTRUSTED_TEXT_CHARS);
    expect(result.text.endsWith(TRUNCATION_MARKER)).toBe(true);
  });

  it('never splits a surrogate pair at the cut', () => {
    const keep = MAX - TRUNCATION_MARKER.length;
    const text = `${'a'.repeat(keep - 1)}\u{1F600}${'b'.repeat(50)}`;

    const result = truncateUntrusted(text, MAX);

    expect(result.text).toBe(`${'a'.repeat(keep - 1)}${TRUNCATION_MARKER}`);
  });

  it('keeps a surrogate pair that ends right at the cut', () => {
    const keep = MAX - TRUNCATION_MARKER.length;
    const text = `${'a'.repeat(keep - 2)}\u{1F600}${'b'.repeat(50)}`;

    const result = truncateUntrusted(text, MAX);

    expect(result.text).toBe(`${'a'.repeat(keep - 2)}\u{1F600}${TRUNCATION_MARKER}`);
  });

  it('returns a frozen result', () => {
    expect(Object.isFrozen(truncateUntrusted('x'.repeat(500), MAX))).toBe(true);
  });

  it.each([MIN_UNTRUSTED_TEXT_CHARS - 1, 0, -5, 150.5, Number.NaN])(
    'refuses %d as a limit',
    (maxChars) => {
      expect(() => truncateUntrusted('text', maxChars)).toThrow(TruncationLimitError);
    },
  );
});
