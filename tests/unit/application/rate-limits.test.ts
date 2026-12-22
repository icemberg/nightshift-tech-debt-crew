import { describe, expect, it } from 'vitest';

import { rateLimitWaiter } from '../../../src/application/rate-limits.ts';
import { PermanentError, RateLimitedError } from '../../../src/domain/errors.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import { NOW } from '../../support/domain.ts';
import { aWorld } from '../../support/use-case-world.ts';

const MINUTE = 60_000;

/** A call that is limited with each of these waits, then answers. */
function limited(waits: readonly number[], endsInMs = 8 * 60 * MINUTE) {
  const world = aWorld();
  const waiter = rateLimitWaiter({ ...world, endsAt: new Date(NOW.getTime() + endsInMs) });
  let calls = 0;
  const call = (): Promise<string> => {
    const waitMs = waits.at(calls);
    calls += 1;
    return waitMs === undefined
      ? Promise.resolve('answer')
      : Promise.reject(new RateLimitedError('github', waitMs, { context: { resource: 'core' } }));
  };
  return {
    world,
    ask: () => waiter(call),
    calls: () => calls,
    waitedMs: () => world.clock.now().getTime() - NOW.getTime(),
  };
}

describe('rateLimitWaiter', () => {
  it('waits exactly as long as asked, then asks again, and logs no retry', async () => {
    const target = limited([7_000, 300_000]);

    expect(await target.ask()).toBe('answer');

    expect(target.waitedMs()).toBe(307_000);
    expect(target.calls()).toBe(3);
    expect(await target.world.runLog.readAll()).toMatchObject([
      { event: 'rate_limit.waiting', level: 'warn', data: { service: 'github', waitMs: 7_000 } },
      { event: 'rate_limit.waiting', data: { waitMs: 300_000, resource: 'core' } },
    ]);
  });

  it('has no limit on how often', async () => {
    const target = limited(Array.from({ length: 100 }, () => 60_000));

    expect(await target.ask()).toBe('answer');
  });

  it('may wait right up to the end of the shift, but not past it', async () => {
    expect(await limited([MINUTE], MINUTE).ask()).toBe('answer');
    const past = limited([MINUTE + 1], MINUTE);

    const error = await rejectionOf(past.ask());

    expect(error).toBeInstanceOf(PermanentError);
    expect(error).toMatchObject({
      code: 'RATE_LIMIT_OUTLASTS_SHIFT',
      context: { service: 'github', waitMs: MINUTE + 1 },
    });
    expect(past.waitedMs()).toBe(0);
    expect(past.world.runLog.names()).toEqual([]);
  });

  it('lets a task in progress finish after the end with a few short waits', async () => {
    expect(await limited([5_000, 5_000], 0).ask()).toBe('answer');
    const third = limited([5_000, 5_000, 5_000], 0);

    expect(await rejectionOf(third.ask())).toMatchObject({ code: 'RATE_LIMIT_OUTLASTS_SHIFT' });
  });

  it('passes any other error on at once', async () => {
    const world = aWorld();
    const failure = new PermanentError('GH_AUTH', 'no');

    const waiter = rateLimitWaiter({ ...world, endsAt: NOW });

    expect(await rejectionOf(waiter(() => Promise.reject(failure)))).toBe(failure);
  });
});
