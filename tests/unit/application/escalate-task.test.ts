import { describe, expect, it } from 'vitest';

import { EscalateTask } from '../../../src/application/use-cases/escalate-task.ts';
import { TaskNotFoundError } from '../../../src/domain/errors.ts';
import { taskIn } from '../../support/domain.ts';
import { aWorld, queueTask, type World } from '../../support/use-case-world.ts';

function escalateTask(world: World): EscalateTask {
  return new EscalateTask(world, { maxUntrustedTextChars: 200 });
}

describe('EscalateTask', () => {
  it.each(['QUEUED', 'FIXING', 'FIXED', 'AWAITING_GATE', 'RETRYABLE'] as const)(
    'hands a %s task to a human with the reason',
    async (status) => {
      const world = aWorld();
      await world.ledger.save(taskIn(status));

      const result = await escalateTask(world).execute({ key: 'AX-1', reason: 'Needs a design.' });

      expect(result).toEqual({ key: 'AX-1', status: 'NEEDS_HUMAN' });
      expect((await world.ledger.get('AX-1'))?.lastFeedback).toBe('Needs a design.');
      expect(world.runLog.names()).toEqual(['task.escalated', 'task.needs_human']);
    },
  );

  it.each(['READY', 'MERGED', 'SKIPPED', 'NEEDS_HUMAN'] as const)(
    'changes nothing for a task that is already %s',
    async (status) => {
      const world = aWorld();
      const task = taskIn(status);
      await world.ledger.save(task);

      const result = await escalateTask(world).execute({ key: 'AX-1', reason: 'Too late.' });

      expect(result.status).toBe(status);
      expect((await world.ledger.get('AX-1'))?.lastFeedback).toBe(task.lastFeedback);
      expect(world.runLog.names()).toEqual([]);
    },
  );

  it('gives the same ledger when it runs twice', async () => {
    const world = aWorld();
    await queueTask(world);
    const use = escalateTask(world);

    await use.execute({ key: 'AX-1', reason: 'First.' });
    const once = await world.ledger.all();
    await use.execute({ key: 'AX-1', reason: 'Second.' });

    expect(await world.ledger.all()).toEqual(once);
  });

  it('cuts a long reason to the budget', async () => {
    const world = aWorld();
    await queueTask(world);

    await escalateTask(world).execute({ key: 'AX-1', reason: 'x'.repeat(5_000) });

    const reason = (await world.ledger.get('AX-1'))?.lastFeedback ?? '';
    expect(reason).toHaveLength(200);
    expect(reason).toMatch(/\[truncated\]$/);
  });

  it('throws TaskNotFoundError for an unknown key', async () => {
    await expect(
      escalateTask(aWorld()).execute({ key: 'AX-9', reason: 'x' }),
    ).rejects.toBeInstanceOf(TaskNotFoundError);
  });
});
