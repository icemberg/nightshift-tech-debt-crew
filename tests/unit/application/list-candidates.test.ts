import { describe, expect, it } from 'vitest';

import { TransientError } from '../../../src/domain/errors.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import {
  aSafeIssue,
  aWorld,
  listCandidates,
  queueTask,
  spend,
} from '../../support/use-case-world.ts';

describe('ListCandidates', () => {
  it('gives the new, safe issues in SonarQube order and counts the others', async () => {
    const world = aWorld();
    await queueTask(world, 'AX-1');
    const [second, third] = [aSafeIssue('AX-2'), aSafeIssue('AX-3')];
    world.issueSource.setIssues([
      third,
      aSafeIssue('AX-1'),
      aSafeIssue('AX-9', { type: 'VULNERABILITY' }),
      second,
      aSafeIssue('AX-4'),
    ]);

    const result = await listCandidates(world, { maxTasksPerNight: 3 }).execute();

    expect(result).toEqual({
      candidates: [third, second],
      alreadyKnown: 1,
      rejected: 1,
      overCap: 1,
      budgetReached: false,
    });
  });

  it('gives nothing and asks SonarQube nothing once the budget is reached', async () => {
    const world = aWorld();
    await spend(world, 'fix-1', 2);
    world.issueSource.setIssues([aSafeIssue('AX-1')]);

    const result = await listCandidates(world, { maxRunUsd: 2 }).execute();

    expect(result).toMatchObject({ candidates: [], budgetReached: true });
    expect(world.issueSource.calls).toBe(0);
  });

  it('passes a failure on without logging it', async () => {
    const world = aWorld();
    const failure = new TransientError('SONAR_UNAVAILABLE', 'HTTP 503');
    world.issueSource.failWith(failure);

    expect(await rejectionOf(listCandidates(world).execute())).toBe(failure);
    expect(world.runLog.names()).toEqual([]);
  });
});
