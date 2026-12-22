import { describe, expect, it } from 'vitest';

import { askedWaitMs } from '../../../src/domain/policies/rate-limit.ts';
import { NOW } from '../../support/domain.ts';

const EPOCH = NOW.getTime() / 1_000;

describe('askedWaitMs', () => {
  it.each<[string, string | undefined, string | undefined, number | undefined]>([
    ['Retry-After in seconds', '7', undefined, 7_000],
    ['Retry-After as a date', 'Thu, 01 Jan 2026 22:05:00 GMT', undefined, 300_000],
    ['Retry-After before a reset', '7', String(EPOCH + 90), 7_000],
    ['a reset as a moment', undefined, String(EPOCH + 90), 90_000],
    ['a reset as a number of seconds', undefined, '45', 45_000],
    ['the reset when Retry-After is unusable', 'soon', '45', 45_000],
    [
      'at least a second for a moment that is past',
      'Thu, 01 Jan 2026 21:00:00 GMT',
      undefined,
      1_000,
    ],
    ['at least a second for zero', '0', undefined, 1_000],
    ['nothing without a header', undefined, undefined, undefined],
    ['nothing for a negative number', '-5', undefined, undefined],
    ['nothing for an empty text', ' ', '', undefined],
  ])('reads %s', (_what, retryAfter, reset, expected) => {
    expect(askedWaitMs({ retryAfter, reset }, NOW)).toBe(expected);
  });
});
