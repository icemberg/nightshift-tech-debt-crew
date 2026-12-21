import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { QueueTask, type QueueTaskOptions } from '../../../src/application/use-cases/queue-task.ts';
import {
  aSafeIssue,
  aWorld,
  queueTask,
  spend,
  startRound,
  type World,
} from '../../support/use-case-world.ts';

const OPTIONS: QueueTaskOptions = {
  maxTasksPerNight: 3,
  maxTasksPerScout: 3,
  maxAttemptsPerTask: 2,
  maxRunUsd: 2,
  maxUntrustedTextChars: 200,
};
const CANDIDATES = ['AX-1', 'AX-2', 'AX-3', 'AX-4'].map((key) => aSafeIssue(key));

function queueOf(world: World, options: Partial<QueueTaskOptions> = {}): QueueTask {
  return new QueueTask(world, { ...OPTIONS, ...options });
}

const input = (key: string, brief = 'Add a private constructor.') => ({
  key,
  brief,
  candidates: CANDIDATES,
});

describe('QueueTask', () => {
  it('queues a candidate with the facts of SonarQube and the brief', async () => {
    const world = aWorld();

    const result = await queueOf(world).execute(input('AX-2'));

    expect(result).toEqual({ key: 'AX-2', outcome: 'QUEUED' });
    expect(await world.ledger.all()).toMatchObject([
      {
        issue: CANDIDATES[1],
        status: 'QUEUED',
        brief: 'Add a private constructor.',
        maxAttempts: 2,
      },
    ]);
    expect(world.runLog.names()).toEqual(['task.queued']);
  });

  it.each(['AX-9', '', 'main', '../AX-1', 'ax-1'])(
    'refuses %j, which is no candidate',
    async (key) => {
      const world = aWorld();

      expect(await queueOf(world).execute(input(key))).toEqual({ key, outcome: 'NOT_A_CANDIDATE' });
      expect(await world.ledger.all()).toEqual([]);
    },
  );

  it('queues nothing over MAX_TASKS_PER_NIGHT, counting every task of the night', async () => {
    const world = aWorld();
    await queueTask(world, 'AX-50');
    const use = queueOf(world, { maxTasksPerNight: 2 });

    const outcomes = [await use.execute(input('AX-1')), await use.execute(input('AX-2'))];

    expect(outcomes.map(({ outcome }) => outcome)).toEqual(['QUEUED', 'CAP_REACHED']);
    expect(await world.ledger.all()).toHaveLength(2);
  });

  it('answers ROUND_FULL once the round has queued MAX_TASKS_PER_SCOUT, until the next round', async () => {
    const world = aWorld();
    const use = queueOf(world, { maxTasksPerScout: 1 });
    await startRound(world);

    const first = [await use.execute(input('AX-1')), await use.execute(input('AX-2'))];
    await startRound(world);
    const next = await use.execute(input('AX-2'));

    expect(first.map(({ outcome }) => outcome)).toEqual(['QUEUED', 'ROUND_FULL']);
    expect(next.outcome).toBe('QUEUED');
  });

  it('answers CAP_REACHED when both the round and the night are full', async () => {
    const world = aWorld();
    const use = queueOf(world, { maxTasksPerScout: 1, maxTasksPerNight: 1 });
    await startRound(world);
    await use.execute(input('AX-1'));

    expect((await use.execute(input('AX-2'))).outcome).toBe('CAP_REACHED');
  });

  it('queues nothing once the budget is reached', async () => {
    const world = aWorld();
    await spend(world, 'scout', 2);

    expect((await queueOf(world).execute(input('AX-1'))).outcome).toBe('BUDGET_REACHED');
    expect(await world.ledger.all()).toEqual([]);
  });

  it('cuts a long brief to the budget', async () => {
    const world = aWorld();

    await queueOf(world).execute(input('AX-1', 'x'.repeat(5_000)));

    expect((await world.ledger.get('AX-1'))?.brief).toHaveLength(200);
  });

  it('never queues a key twice, or one that is no candidate, whatever the Scout asks for', async () => {
    const keys = fc.constantFrom('AX-1', 'AX-2', 'AX-3', 'AX-4', 'AX-5', 'main');
    await fc.assert(
      fc.property(fc.array(keys, { maxLength: 20 }), async (asked) => {
        const world = aWorld();
        const use = queueOf(world);
        for (const key of asked) {
          await use.execute(input(key));
        }

        const queued = (await world.ledger.all()).map((task) => task.issue.key);

        expect(new Set(queued).size).toBe(queued.length);
        expect(queued.length).toBeLessThanOrEqual(3);
        expect(CANDIDATES.map(({ key }) => key)).toEqual(expect.arrayContaining(queued));
      }),
    );
  });
});
