import { describe, expect, it } from 'vitest';

import { TransientError } from '../../../src/domain/errors.ts';
import {
  BASE_DELAY_MS,
  MAX_DELAY_MS,
  MAX_TRIES,
  backoffMs,
  withBackoff,
} from '../../../src/domain/policies/backoff.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import { NOW } from '../../support/domain.ts';
import { FixedClock } from '../../support/fakes/fixed-clock.ts';

describe('backoffMs', () => {
  it('doubles the ceiling after each failed try, from the base delay', () => {
    const top = (): number => 0.999_999;

    expect(backoffMs(1, top)).toBe(BASE_DELAY_MS - 1);
    expect(backoffMs(2, top)).toBe(2 * BASE_DELAY_MS - 1);
    expect(backoffMs(3, top)).toBe(4 * BASE_DELAY_MS - 1);
  });

  it('never waits longer than the cap', () => {
    expect(backoffMs(20, () => 0.999_999)).toBe(MAX_DELAY_MS - 1);
  });

  it('applies full jitter: anywhere from zero up to the ceiling', () => {
    expect(backoffMs(2, () => 0)).toBe(0);
    expect(backoffMs(2, () => 0.5)).toBe(BASE_DELAY_MS);
  });
});

describe('withBackoff', () => {
  it('waits on the clock between tries and stops after the last one', async () => {
    const clock = new FixedClock();
    let tries = 0;

    const error = await rejectionOf(
      withBackoff({ clock, random: () => 0.5 }, () => {
        tries += 1;
        return Promise.reject(new TransientError('HTTP_503', 'unavailable'));
      }),
    );

    expect(error).toBeInstanceOf(TransientError);
    expect(tries).toBe(MAX_TRIES);
    expect(clock.now().getTime() - NOW.getTime()).toBe(BASE_DELAY_MS / 2 + BASE_DELAY_MS);
  });

  it('stops when beforeRetry fails, even with a transient error', async () => {
    const resetFailed = new TransientError('RESET', 'could not reset');
    let tries = 0;
    const options = {
      clock: new FixedClock(),
      random: (): number => 0,
      beforeRetry: (): Promise<void> => Promise.reject(resetFailed),
    };

    const error = await rejectionOf(
      withBackoff(options, () => {
        tries += 1;
        return Promise.reject(new TransientError('HTTP_503', 'unavailable'));
      }),
    );

    expect(error).toBe(resetFailed);
    expect(tries).toBe(1);
  });
});
