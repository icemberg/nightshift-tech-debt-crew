import { describe, expect, it } from 'vitest';

import { PermanentError, TransientError } from '../../../src/domain/errors.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import { FixedClock } from '../../support/fakes/fixed-clock.ts';
import { InMemoryRunLog } from '../../support/fakes/in-memory-run-log.ts';
import { CREW, firstNight } from '../../support/report.ts';
import { aWorld, buildReport, fixedTask, verifyFix } from '../../support/use-case-world.ts';

const INPUT = { id: '2026-01-01', narrative: 'A calm night.' };

async function aPublishedFix() {
  const world = aWorld();
  await fixedTask(world);
  world.gate.status = ({ sha }) =>
    Promise.resolve({ status: 'PASSED', sha, failedConditions: [] } as never);
  await verifyFix(world).execute({ key: 'AX-1' });
  return world;
}

describe('BuildReport', () => {
  it('puts the words of the Reporter and the crew next to the numbers', async () => {
    const report = await buildReport(aWorld()).execute(INPUT);

    expect(report).toMatchObject({
      ...INPUT,
      crew: CREW,
      isBuiltAfterwards: false,
      summary: { totalTasks: 0 },
      reviews: { flagged: [], unchecked: 0 },
    });
  });

  it('flags the three pull requests of the first night that changed an expected value', async () => {
    const use = await firstNight(new InMemoryRunLog(new FixedClock()));

    const { reviews } = await use.execute(INPUT);

    expect(reviews.unchecked).toBe(0);
    expect(reviews.flagged.map(({ pullRequestUrl }) => pullRequestUrl?.split('/').at(-1))).toEqual([
      ...['8', '10', '13'],
    ]);
    expect(reviews.flagged[0]).toMatchObject({
      title: 'fix(MinuteTest): change this invalid time zone ID [java:S9363]',
      reasons: ['changes expected values'],
    });
  });

  it('flags nothing about a fix that today passes every rule', async () => {
    const { reviews } = await buildReport(await aPublishedFix()).execute(INPUT);

    expect(reviews).toEqual({ flagged: [], unchecked: 0 });
  });

  it.each([
    ['git fails', () => Promise.reject(new TransientError('GIT_TIMEOUT', 'x'))],
    ['the clone does not hold its commit', () => Promise.resolve(undefined)],
  ])('counts a pull request as unchecked when %s, and goes on', async (_what, recordedFix) => {
    const world = await aPublishedFix();
    world.workspace.recordedFix = recordedFix;

    const { reviews } = await buildReport(world).execute(INPUT);

    expect(reviews).toEqual({ flagged: [], unchecked: 1 });
  });

  it.each([new PermanentError('INTERRUPTED', 'stop'), new Error('a bug')])(
    'does not hide %s',
    async (failure) => {
      const world = await aPublishedFix();
      world.workspace.recordedFix = () => Promise.reject(failure);

      expect(await rejectionOf(buildReport(world).execute(INPUT))).toBe(failure);
    },
  );

  describe('rebuild', () => {
    it('takes the words and the crew from what was published last', async () => {
      const world = aWorld();
      for (const narrative of ['First.', 'Second.']) {
        const data = { id: INPUT.id, narrative, crew: [`scout: ${narrative}`] };
        await world.runLog.append({ level: 'info', event: 'report.published', data });
      }

      expect(await buildReport(world).rebuild(INPUT.id)).toMatchObject({
        id: INPUT.id,
        narrative: 'Second.',
        crew: ['scout: Second.'],
        isBuiltAfterwards: true,
      });
    });

    it('names the models in the log of a night that did not record its words', async () => {
      const world = aWorld();
      for (const model of ['openai:a', 'openai:b', 'openai:a']) {
        const data = { id: model, usd: 1, coveredUsd: 0, model };
        await world.runLog.append({ level: 'info', event: 'spend.recorded', data });
      }
      await world.runLog.append({ level: 'info', event: 'report.published', data: { id: 'x' } });

      const report = await buildReport(world).rebuild(INPUT.id);

      expect(report.narrative).toBeUndefined();
      expect(report.crew).toEqual(['agents: openai:a, openai:b', 'fixes: Tirion']);
    });
  });
});
