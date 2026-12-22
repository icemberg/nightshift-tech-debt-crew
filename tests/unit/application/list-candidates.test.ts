import { describe, expect, it } from 'vitest';

import { TransientError } from '../../../src/domain/errors.ts';
import { ListCandidates } from '../../../src/application/use-cases/list-candidates.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import {
  SCOUT_DEFAULTS,
  escalateTask,
  aSafeIssue,
  aWorld,
  listCandidates,
  openedEarlier,
  pushedEarlier,
  queueTask,
  spend,
  startRound,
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
      alreadyPublished: 0,
      handedOver: 0,
      ruleLeftOut: 0,
      overRoundCap: 0,
      overCap: 1,
      budgetReached: false,
      records: [],
    });
  });

  describe('within one Scout round', () => {
    const issues = ['AX-1', 'AX-2', 'AX-3', 'AX-4', 'AX-5', 'AX-6'].map((key) => aSafeIssue(key));

    it('stops at MAX_TASKS_PER_SCOUT, and tells later rounds from what no longer fits tonight', async () => {
      const world = aWorld();
      world.issueSource.setIssues(issues);
      await startRound(world);

      const caps = { maxTasksPerScout: 2, maxTasksPerNight: 5 };
      const result = await listCandidates(world, caps).execute();

      expect(result).toMatchObject({
        candidates: issues.slice(0, 2),
        overRoundCap: 3,
        overCap: 1,
      });
    });

    it('counts what the round has already queued, but not what earlier rounds did', async () => {
      const world = aWorld();
      world.issueSource.setIssues(issues);
      await queueTask(world, 'AX-1');
      await startRound(world);
      await queueTask(world, 'AX-2');

      const result = await listCandidates(world, { maxTasksPerScout: 2 }).execute();

      expect(result).toMatchObject({ candidates: [issues[2]], alreadyKnown: 2, overRoundCap: 3 });
    });

    it('offers only what fits in the night when that is less', async () => {
      const world = aWorld();
      world.issueSource.setIssues(issues);
      await queueTask(world, 'AX-1');
      await startRound(world);

      const caps = { maxTasksPerScout: 3, maxTasksPerNight: 2 };
      const result = await listCandidates(world, caps).execute();

      expect(result).toMatchObject({ candidates: [issues[1]], overRoundCap: 0, overCap: 4 });
    });
  });

  describe('with fixes of earlier nights on the code host', () => {
    it.each([
      ['branch is still there', pushedEarlier],
      ['pull request is open', openedEarlier],
    ])('leaves out an issue whose %s, without using up the cap', async (_what, publish) => {
      const world = aWorld();
      await publish(world, 'AX-1');
      const next = aSafeIssue('AX-2');
      world.issueSource.setIssues([aSafeIssue('AX-1'), next]);

      const result = await listCandidates(world, { maxTasksPerNight: 1 }).execute();

      expect(result).toMatchObject({ candidates: [next], alreadyPublished: 1, overCap: 0 });
    });

    it('offers an issue again when its pull request is closed and its branch gone', async () => {
      const world = aWorld();
      await openedEarlier(world, 'AX-1');
      await world.pullRequests.close(1, 'Not wanted.');
      const issue = aSafeIssue('AX-1');
      world.issueSource.setIssues([issue]);

      const result = await listCandidates(world).execute();

      expect(result).toMatchObject({ candidates: [issue], alreadyPublished: 0 });
    });

    it('asks for a pull request only when the answer can matter', async () => {
      const world = aWorld();
      await pushedEarlier(world, 'AX-1');
      const issues = ['AX-1', 'AX-2', 'AX-3'].map((key) => aSafeIssue(key));
      world.issueSource.setIssues([aSafeIssue('AX-9', { type: 'VULNERABILITY' }), ...issues]);
      const asked: string[] = [];
      const pullRequests = {
        findOpen: (branch: string) => {
          asked.push(branch);
          return world.pullRequests.findOpen(branch);
        },
      };

      const options = { ...SCOUT_DEFAULTS, maxTasksPerNight: 1 };
      await new ListCandidates({ ...world, pullRequests }, options).execute();

      expect(asked).toEqual(['nightshift/AX-2']);
    });
  });

  describe('with an issue that a night handed to a human', () => {
    const HANDED_AT = '2026-01-01T20:00:00.000Z';

    it.each([
      ['SonarQube has not updated it since', '2026-01-01T19:59:59.000Z', false],
      ['it was updated at that very moment', HANDED_AT, false],
      ['SonarQube does not say when it was updated', undefined, false],
      ['SonarQube has updated it since', '2026-01-01T20:00:01.000Z', true],
    ])('when %s', async (_what, updatedAt, isOffered) => {
      const world = aWorld();
      await world.handedOver.add('AX-1', HANDED_AT);
      const issue = aSafeIssue('AX-1', { updatedAt });
      world.issueSource.setIssues([issue]);

      const result = await listCandidates(world).execute();

      expect(result).toMatchObject({
        candidates: isOffered ? [issue] : [],
        handedOver: isOffered ? 0 : 1,
      });
    });

    it('does not use up the caps', async () => {
      const world = aWorld();
      await world.handedOver.add('AX-1', HANDED_AT);
      const next = aSafeIssue('AX-2');
      world.issueSource.setIssues([aSafeIssue('AX-1'), next]);

      const result = await listCandidates(world, { maxTasksPerNight: 1 }).execute();

      expect(result).toMatchObject({ candidates: [next], overCap: 0 });
    });
  });

  it('leaves out a rule whose fixes failed twice in a row tonight, and no other', async () => {
    const world = aWorld();
    const other = aSafeIssue('AX-4', { rule: 'java:S1481' });
    world.issueSource.setIssues([aSafeIssue('AX-3'), other]);
    for (const key of ['AX-1', 'AX-2']) {
      await queueTask(world, key);
      await escalateTask(world).execute({ key, reason: 'No luck.' });
    }

    const result = await listCandidates(world).execute();

    expect(result).toMatchObject({
      candidates: [other],
      ruleLeftOut: 1,
      records: [{ rule: 'java:S1118', needsHuman: 2 }],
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
