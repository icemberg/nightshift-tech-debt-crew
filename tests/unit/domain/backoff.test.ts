import { describe, expect, it } from 'vitest';

import { BASE_DELAY_MS, MAX_DELAY_MS, backoffMs } from '../../../src/domain/policies/backoff.ts';

describe('backoffMs', () => {
  const top = (): number => 0.999_999;

  it('doubles the ceiling after each failed try, from the base delay', () => {
    expect(backoffMs(1, top)).toBe(BASE_DELAY_MS - 1);
    expect(backoffMs(2, top)).toBe(2 * BASE_DELAY_MS - 1);
    expect(backoffMs(3, top)).toBe(4 * BASE_DELAY_MS - 1);
  });

  it('never waits longer than the cap', () => {
    expect(backoffMs(20, top)).toBe(MAX_DELAY_MS - 1);
  });

  it('waits at least half of the ceiling, so a blip has time to pass', () => {
    expect(backoffMs(2, () => 0)).toBe(BASE_DELAY_MS);
  });
});
