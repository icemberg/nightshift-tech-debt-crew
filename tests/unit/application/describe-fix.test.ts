import { describe, expect, it } from 'vitest';

import { DescribeFix } from '../../../src/application/use-cases/describe-fix.ts';
import { TaskNotFoundError } from '../../../src/domain/errors.ts';
import { A_DESCRIPTION, taskIn } from '../../support/domain.ts';
import { aWorld, fixedTask } from '../../support/use-case-world.ts';

const INPUT = { key: 'AX-1', attempt: 1, description: A_DESCRIPTION };

describe('DescribeFix', () => {
  it('records the description on the attempt that was committed', async () => {
    const world = aWorld();
    await fixedTask(world);

    const result = await new DescribeFix(world).execute(INPUT);

    expect(result).toEqual({ key: 'AX-1', status: 'FIXED', outcome: 'DESCRIBED' });
    expect((await world.ledger.get('AX-1'))?.attempts.at(-1)?.description).toEqual(A_DESCRIPTION);
    expect(world.runLog.names().at(-1)).toBe('fix.described');
  });

  it('changes nothing when it runs twice', async () => {
    const world = aWorld();
    await fixedTask(world);
    const use = new DescribeFix(world);
    await use.execute(INPUT);
    const once = await world.ledger.all();
    const events = world.runLog.names();
    world.clock.advance(1_000);

    const again = await use.execute(INPUT);

    expect(again.outcome).toBe('DESCRIBED');
    expect(await world.ledger.all()).toEqual(once);
    expect(world.runLog.names()).toEqual(events);
  });

  it.each(['QUEUED', 'FIXING', 'RETRYABLE', 'AWAITING_GATE', 'READY', 'NEEDS_HUMAN'] as const)(
    'describes nothing for a %s task',
    async (status) => {
      const world = aWorld();
      await world.ledger.save(taskIn(status));

      const result = await new DescribeFix(world).execute(INPUT);

      expect(result).toEqual({ key: 'AX-1', status, outcome: 'NOT_FIXED' });
      expect(await world.ledger.all()).toEqual([taskIn(status)]);
    },
  );

  it('describes no other attempt than the one it is about', async () => {
    const world = aWorld();
    await fixedTask(world);

    expect((await new DescribeFix(world).execute({ ...INPUT, attempt: 2 })).outcome).toBe(
      'NOT_FIXED',
    );
  });

  it('throws TaskNotFoundError for an unknown key', async () => {
    await expect(new DescribeFix(aWorld()).execute(INPUT)).rejects.toBeInstanceOf(
      TaskNotFoundError,
    );
  });
});
