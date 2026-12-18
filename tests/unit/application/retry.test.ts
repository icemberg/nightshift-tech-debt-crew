import { describe, expect, it } from 'vitest';

import {
  BASE_DELAY_MS,
  MAX_DELAY_MS,
  MAX_TRIES,
  backoffMs,
  retryTransient,
} from '../../../src/application/retry.ts';
import { IssueRejectedError, PermanentError, TransientError } from '../../../src/domain/errors.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import { NOW } from '../../support/domain.ts';
import { FixedClock } from '../../support/fakes/fixed-clock.ts';
import { InMemoryRunLog } from '../../support/fakes/in-memory-run-log.ts';

function context(random = (): number => 0.5): {
  clock: FixedClock;
  runLog: InMemoryRunLog;
  random: () => number;
} {
  const clock = new FixedClock();
  return { clock, runLog: new InMemoryRunLog(clock), random };
}

/** Fails with each error in turn, then returns 'done'. */
function failing(...errors: Error[]): { work: () => Promise<string>; calls: () => number } {
  let calls = 0;
  return {
    work: () => {
      const error = errors.at(calls);
      calls += 1;
      return error === undefined ? Promise.resolve('done') : Promise.reject(error);
    },
    calls: () => calls,
  };
}

const transient = (): TransientError => new TransientError('HTTP_503', 'unavailable');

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

describe('retryTransient', () => {
  it('returns the result once a transient failure clears, waiting on the clock', async () => {
    const ctx = context();
    const step = failing(transient(), transient());

    const result = await retryTransient(ctx, { name: 'test.step' }, step.work);

    expect(result).toBe('done');
    expect(step.calls()).toBe(3);
    expect(ctx.clock.now().getTime() - NOW.getTime()).toBe(BASE_DELAY_MS / 2 + BASE_DELAY_MS);
  });

  it('logs each retry with the step, the error code and the next try', async () => {
    const ctx = context();

    await retryTransient(ctx, { name: 'test.step', taskKey: 'AX-1' }, failing(transient()).work);

    expect(await ctx.runLog.readAll()).toEqual([
      expect.objectContaining({
        event: 'retry.scheduled',
        level: 'warn',
        taskKey: 'AX-1',
        data: { step: 'test.step', code: 'HTTP_503', nextTry: 2, delayMs: BASE_DELAY_MS / 2 },
      }),
    ]);
  });

  it('runs beforeRetry before each new try', async () => {
    const ctx = context();
    const order: string[] = [];
    const step = failing(transient());
    const work = (): Promise<string> => {
      order.push('try');
      return step.work();
    };
    const beforeRetry = (): Promise<void> => {
      order.push('reset');
      return Promise.resolve();
    };

    await retryTransient(ctx, { name: 'test.step', beforeRetry }, work);

    expect(order).toEqual(['try', 'reset', 'try']);
  });

  it(`throws the last transient error after ${String(MAX_TRIES)} tries`, async () => {
    const ctx = context();
    const last = transient();
    const step = failing(transient(), transient(), last, transient());

    const error = await rejectionOf(retryTransient(ctx, { name: 'test.step' }, step.work));

    expect(error).toBe(last);
    expect(step.calls()).toBe(MAX_TRIES);
  });

  it.each([
    ['a PermanentError', new PermanentError('AUTH', 'rejected')],
    ['a DomainError', new IssueRejectedError('rejected')],
    ['a plain Error', new Error('bug')],
  ])('does not retry %s', async (_label, failure) => {
    const ctx = context();
    const step = failing(failure);

    expect(await rejectionOf(retryTransient(ctx, { name: 'test.step' }, step.work))).toBe(failure);
    expect(step.calls()).toBe(1);
  });
});
