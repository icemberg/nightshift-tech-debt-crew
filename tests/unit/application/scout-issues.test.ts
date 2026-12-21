import { describe, expect, it } from 'vitest';

import { PermanentError, TransientError } from '../../../src/domain/errors.ts';
import { FixTask } from '../../../src/domain/model/fix-task.ts';
import { NOW } from '../../support/domain.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import {
  ScoutIssues,
  type ScoutIssuesPorts,
} from '../../../src/application/use-cases/scout-issues.ts';
import {
  SCOUT_DEFAULTS,
  aSafeIssue,
  aWorld,
  pushedEarlier,
  scoutIssues,
  spend,
} from '../../support/use-case-world.ts';

describe('ScoutIssues', () => {
  it('queues each new safe issue as a QUEUED task, in SonarQube order', async () => {
    const world = aWorld();
    world.issueSource.setIssues([aSafeIssue('AX-2'), aSafeIssue('AX-1')]);

    const result = await scoutIssues(world, { maxAttemptsPerTask: 3 }).execute();

    expect(result).toEqual({
      queued: ['AX-2', 'AX-1'],
      alreadyKnown: 0,
      rejected: 0,
      alreadyPublished: 0,
      overRoundCap: 0,
      overCap: 0,
      budgetReached: false,
    });
    const tasks = await world.ledger.all();
    expect(tasks.map((task) => [task.issue.key, task.status, task.maxAttempts])).toEqual([
      ['AX-2', 'QUEUED', 3],
      ['AX-1', 'QUEUED', 3],
    ]);
  });

  it('skips keys already in the ledger and leaves those tasks as they are', async () => {
    const world = aWorld();
    const fixing = FixTask.queue(aSafeIssue('AX-1'), { maxAttempts: 2, now: NOW }).transition(
      { type: 'start_fix' },
      NOW,
    );
    await world.ledger.save(fixing);
    world.issueSource.setIssues([aSafeIssue('AX-1'), aSafeIssue('AX-2')]);

    const result = await scoutIssues(world).execute();

    expect(result.queued).toEqual(['AX-2']);
    expect(result.alreadyKnown).toBe(1);
    expect((await world.ledger.get('AX-1'))?.status).toBe('FIXING');
  });

  it('queues a key repeated in the list once', async () => {
    const world = aWorld();
    world.issueSource.setIssues([aSafeIssue('AX-1'), aSafeIssue('AX-1')]);

    const result = await scoutIssues(world).execute();

    expect(result.queued).toEqual(['AX-1']);
    expect(result.alreadyKnown).toBe(1);
  });

  it('counts the tasks already in the ledger against MAX_TASKS_PER_NIGHT', async () => {
    const world = aWorld();
    await world.ledger.save(FixTask.queue(aSafeIssue('AX-1'), { maxAttempts: 2, now: NOW }));
    world.issueSource.setIssues(['AX-2', 'AX-3', 'AX-4'].map((key) => aSafeIssue(key)));

    const result = await scoutIssues(world, { maxTasksPerNight: 3 }).execute();

    expect(result.queued).toEqual(['AX-2', 'AX-3']);
    expect(result.overCap).toBe(1);
    expect(await world.ledger.all()).toHaveLength(3);
  });

  it('rejects issues the policy refuses and keys that are unsafe in a branch name', async () => {
    const world = aWorld();
    world.issueSource.setIssues([
      aSafeIssue('AX-1', { rule: 'java:S2095' }),
      aSafeIssue('AX-2', { type: 'VULNERABILITY' }),
      aSafeIssue('../main'),
      aSafeIssue('AX-3', { component: 'gen/Generated.java' }),
      aSafeIssue('AX-4'),
    ]);

    const result = await scoutIssues(world).execute();

    expect(result.queued).toEqual(['AX-4']);
    expect(result.rejected).toBe(4);
  });

  it('queues nothing and asks SonarQube nothing once the budget is reached', async () => {
    const world = aWorld();
    await spend(world, 'fix-1', 2);
    world.issueSource.setIssues([aSafeIssue('AX-1')]);

    const result = await scoutIssues(world, { maxRunUsd: 2 }).execute();

    expect(result).toMatchObject({ queued: [], budgetReached: true });
    expect(world.issueSource.calls).toBe(0);
    expect(await world.ledger.all()).toEqual([]);
  });

  it('logs what it selected', async () => {
    const world = aWorld();
    await pushedEarlier(world, 'AX-2');
    world.issueSource.setIssues([aSafeIssue('AX-1'), aSafeIssue('AX-2')]);

    await scoutIssues(world).execute();

    const events = await world.runLog.readAll();
    expect(events.at(-1)).toMatchObject({
      event: 'scout.selected',
      data: {
        queued: ['AX-1'],
        alreadyKnown: 0,
        rejected: 0,
        alreadyPublished: 1,
        overCap: 0,
        budgetReached: false,
      },
    });
  });

  it('retries SonarQube after a transient failure', async () => {
    const world = aWorld();
    const source = world.issueSource;
    const flaky = {
      calls: 0,
      listOpenIssues() {
        flaky.calls += 1;
        return flaky.calls === 1
          ? Promise.reject(new TransientError('SONAR_UNAVAILABLE', 'HTTP 503'))
          : source.listOpenIssues();
      },
    };
    source.setIssues([aSafeIssue('AX-1')]);

    const result = await new ScoutIssues(
      { ...world, issueSource: flaky },
      SCOUT_DEFAULTS,
    ).execute();

    expect(result.queued).toEqual(['AX-1']);
    expect(world.runLog.names()).toContain('retry.scheduled');
  });

  it('gives up after three transient failures and queues nothing', async () => {
    const world = aWorld();
    world.issueSource.failWith(new TransientError('SONAR_UNAVAILABLE', 'HTTP 503'));

    const error = await rejectionOf(scoutIssues(world).execute());

    expect(error).toBeInstanceOf(TransientError);
    expect(world.issueSource.calls).toBe(3);
    expect(await world.ledger.all()).toEqual([]);
  });

  const unreachable = (): Promise<never> =>
    Promise.reject(new TransientError('UNREACHABLE', 'HTTP 502'));

  it.each<[string, Partial<ScoutIssuesPorts>]>([
    ['branches', { workspace: { publishedBranches: unreachable } }],
    ['pull requests', { pullRequests: { findOpen: unreachable } }],
  ])('queues nothing when the code host cannot tell its %s', async (_what, ports) => {
    const world = aWorld();
    world.issueSource.setIssues([aSafeIssue('AX-1')]);

    const error = await rejectionOf(
      new ScoutIssues({ ...world, ...ports }, SCOUT_DEFAULTS).execute(),
    );

    expect(error).toMatchObject({ code: 'UNREACHABLE' });
    expect(await world.ledger.all()).toEqual([]);
  });

  it('does not retry a permanent failure', async () => {
    const world = aWorld();
    world.issueSource.failWith(new PermanentError('SONAR_AUTH', 'HTTP 401'));

    expect(await rejectionOf(scoutIssues(world).execute())).toBeInstanceOf(PermanentError);
    expect(world.issueSource.calls).toBe(1);
  });
});
