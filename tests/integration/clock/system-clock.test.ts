import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SystemClock } from '../../../src/infrastructure/clock/system-clock.ts';

const START = new Date('2026-01-01T22:00:00.000Z');
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

describe('SystemClock', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: START });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** Whether the wait has ended, kept up to date while the fake time moves. */
  function watch(wait: Promise<void>): { ended: boolean } {
    const state = { ended: false };
    void wait.then(() => {
      state.ended = true;
    });
    return state;
  }

  it('tells the system time', () => {
    const clock = new SystemClock();

    vi.setSystemTime(START.getTime() + MINUTE_MS);

    expect(clock.now()).toEqual(new Date('2026-01-01T22:01:00.000Z'));
  });

  it('keeps running from where it was when the system time is set back', () => {
    const clock = new SystemClock();

    vi.setSystemTime(START.getTime() - 60 * MINUTE_MS);
    const afterCorrection = clock.now().getTime();
    vi.advanceTimersByTime(MINUTE_MS);

    expect(afterCorrection).toBe(START.getTime());
    expect(clock.now().getTime()).toBe(START.getTime() + MINUTE_MS);
  });

  it('does not stretch a wait when the system time is set back', async () => {
    const wait = watch(new SystemClock().wait(MINUTE_MS));

    vi.setSystemTime(START.getTime() - 60 * MINUTE_MS);
    await vi.advanceTimersByTimeAsync(MINUTE_MS);

    expect(wait.ended).toBe(true);
  });

  it('waits the whole time when it is too long for one Node timer', async () => {
    const wait = watch(new SystemClock().wait(30 * DAY_MS));

    await vi.advanceTimersByTimeAsync(30 * DAY_MS - 1);
    const endedEarly = wait.ended;
    await vi.advanceTimersByTimeAsync(1);

    expect(endedEarly).toBe(false);
    expect(wait.ended).toBe(true);
  });

  it.each([0, -5])('does not wait for %i ms', async (ms) => {
    await new SystemClock().wait(ms);

    expect(vi.getTimerCount()).toBe(0);
  });
});
