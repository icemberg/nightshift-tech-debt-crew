import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { PublishReport } from '../../../src/application/use-cases/publish-report.ts';
import { TransientError } from '../../../src/domain/errors.ts';
import { FixTask } from '../../../src/domain/model/fix-task.ts';
import { TASK_STATUSES, type TaskStatus } from '../../../src/domain/model/task-status.ts';
import { SHIFT_RESUMED_EVENT } from '../../../src/domain/policies/budget.ts';
import type { ReportPublisher } from '../../../src/domain/ports/report-publisher.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import { stateOf, taskIn } from '../../support/domain.ts';
import { CREW } from '../../support/report.ts';
import {
  aWorld,
  buildNightSummary,
  buildReport,
  publishReport,
  spend,
  type World,
} from '../../support/use-case-world.ts';

/** A task in `status` for issue `key`. */
function taskWithKey(status: TaskStatus, key: string): FixTask {
  const state = stateOf(taskIn(status));
  return FixTask.restore({ ...state, issue: { ...state.issue, key }, branch: `nightshift/${key}` });
}

async function seed(world: World, statuses: readonly TaskStatus[]): Promise<void> {
  for (const [index, status] of statuses.entries()) {
    await world.ledger.save(taskWithKey(status, `AX-${String(index + 1)}`));
  }
}

describe('BuildNightSummary', () => {
  it('counts every task in the ledger by status and lists those needing a human', async () => {
    const world = aWorld();
    await seed(world, ['READY', 'READY', 'NEEDS_HUMAN', 'SKIPPED']);

    const summary = await buildNightSummary(world).execute();

    expect(summary.totalTasks).toBe(4);
    expect(summary.countsByStatus).toMatchObject({
      READY: 2,
      NEEDS_HUMAN: 1,
      SKIPPED: 1,
      MERGED: 0,
    });
    expect(summary.needsHuman).toMatchObject([{ key: 'AX-3', reason: 'merge conflict' }]);
    expect(summary.ready.map(({ key }) => key)).toEqual(['AX-1', 'AX-2']);
  });

  it('takes the spend and the recovered crashes from the run log', async () => {
    const world = aWorld();
    await spend(world, 'fix-1', 0.5);
    await spend(world, 'fix-1', 0.5);
    await spend(world, 'fix-2', 0.25, 0.125);
    await world.runLog.append({ level: 'warn', event: SHIFT_RESUMED_EVENT, data: {} });

    const summary = await buildNightSummary(world).execute();

    expect(summary).toMatchObject({
      spend: { estimatedUsd: 0.75, coveredUsd: 0.125, billableUsd: 0.625 },
      recoveredCrashes: 1,
      times: { scoutRounds: 0, waits: 0 },
    });
  });

  it('always counts exactly the ledger, and gives the same summary when run twice', async () => {
    await fc.assert(
      fc.property(
        fc.array(fc.constantFrom(...TASK_STATUSES), { maxLength: 20 }),
        async (statuses) => {
          const world = aWorld();
          await seed(world, statuses);
          const use = buildNightSummary(world);

          const first = await use.execute();

          const counted = Object.values(first.countsByStatus).reduce((sum, n) => sum + n, 0);
          expect(counted).toBe(statuses.length);
          expect(first.totalTasks).toBe((await world.ledger.all()).length);
          expect(await use.execute()).toEqual(first);
        },
      ),
    );
  });
});

describe('PublishReport', () => {
  it('sends the report once per shift date', async () => {
    const world = aWorld();
    await seed(world, ['READY']);
    const use = publishReport(world);

    const first = await use.execute({ shiftDate: '2026-01-01', narrative: 'A calm night.' });
    const second = await use.execute({ shiftDate: '2026-01-01', narrative: 'A calm night.' });

    expect([first.outcome, second.outcome]).toEqual(['SENT', 'ALREADY_SENT']);
    expect(world.publisher.reports()).toHaveLength(1);
    expect(world.runLog.names()).toEqual(['report.published', 'report.already_sent']);
  });

  it('keeps the words and the crew in the log, so the report can be built again', async () => {
    const world = aWorld();

    await publishReport(world).execute({ shiftDate: '2026-01-01', narrative: 'A calm night.' });

    expect(await world.runLog.readAll()).toMatchObject([
      {
        event: 'report.published',
        data: { id: '2026-01-01', narrative: 'A calm night.', crew: CREW },
      },
    ]);
  });

  it('reports the ledger numbers, whatever the narrative claims', async () => {
    const world = aWorld();
    await seed(world, ['READY', 'NEEDS_HUMAN']);

    await publishReport(world).execute({
      shiftDate: '2026-01-01',
      narrative: 'We fixed 99 issues and nothing needs a human.',
    });

    const [report] = world.publisher.reports();
    expect(report?.summary).toMatchObject({
      totalTasks: 2,
      countsByStatus: { READY: 1, NEEDS_HUMAN: 1 },
    });
    expect(report?.narrative).toBe('We fixed 99 issues and nothing needs a human.');
  });

  it('passes a failed delivery on, and does not log it as published', async () => {
    const world = aWorld();
    const failure = new TransientError('DISCORD_503', 'HTTP 503');
    const broken: ReportPublisher = { publish: () => Promise.reject(failure) };
    const use = new PublishReport({ ...world, publisher: broken }, buildReport(world));

    const error = await rejectionOf(use.execute({ shiftDate: '2026-01-01', narrative: 'ok' }));

    expect(error).toBe(failure);
    expect(world.runLog.names()).toEqual([]);
  });
});
