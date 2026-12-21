import { describe, expect, it } from 'vitest';

import { FixTask } from '../../src/domain/model/fix-task.ts';
import { NOW } from '../support/domain.ts';
import { InMemoryTaskLedger } from '../support/fakes/in-memory-task-ledger.ts';
import {
  APP,
  APP_FIXED,
  APP_SOURCE,
  aSafeIssue,
  analysis,
  aWorld,
  fixIssue,
  fixedTask,
  queueing,
  queueTask,
  scoutIssues,
  spend,
  startRound,
  verifyFix,
  type World,
} from '../support/use-case-world.ts';

interface Caps {
  readonly maxTasksPerScout: number;
  readonly maxTasksPerNight?: number;
}

const OTHER = 'd'.repeat(40);
const failed = { outcome: { status: 'FAILED', summary: 'could not fix it' } } as const;
const input = (attempt: number): { key: string; brief: string; attempt: number } => ({
  key: 'AX-1',
  brief: 'Fix it.',
  attempt,
});

describe('use-case guardrails', () => {
  it('hands a task to a human once MAX_ATTEMPTS_PER_TASK attempts have failed', async () => {
    const world = aWorld();
    await queueTask(world, 'AX-1', 2);
    world.fixer.willRun(failed, failed, failed);

    await fixIssue(world).execute(input(1));
    await fixIssue(world).execute(input(2));
    const third = await fixIssue(world).execute(input(3));

    expect(third.status).toBe('NEEDS_HUMAN');
    expect(world.fixer.requests()).toHaveLength(2);
  });

  describe('once the budget is reached', () => {
    it('queues no new task', async () => {
      const world = aWorld();
      await spend(world, 'fix-1', 2);
      world.issueSource.setIssues([aSafeIssue('AX-1')]);

      expect((await scoutIssues(world).execute()).queued).toEqual([]);
    });

    it('starts no new attempt, neither a first one nor a retry', async () => {
      const world = aWorld();
      await queueTask(world, 'AX-1');
      await queueTask(world, 'AX-2');
      world.fixer.willRun(failed);
      await fixIssue(world).execute(input(1));
      await spend(world, 'fix-1', 2);

      const retry = await fixIssue(world).execute(input(2));
      const first = await fixIssue(world).execute({ ...input(1), key: 'AX-2' });

      expect([retry.outcome, first.outcome]).toEqual(['BUDGET_REACHED', 'BUDGET_REACHED']);
      expect(world.fixer.requests()).toHaveLength(1);
    });

    it('does not count what a subscription covers', async () => {
      const world = aWorld();
      await spend(world, 'fix-1', 50, 50);
      world.issueSource.setIssues([aSafeIssue('AX-1')]);
      world.fixer.willRun(failed);

      expect((await scoutIssues(world).execute()).queued).toEqual(['AX-1']);
      expect((await fixIssue(world).execute(input(1))).outcome).toBe('FAILED');
    });

    it('still finishes verifying the current task', async () => {
      const world = aWorld();
      const sha = await fixedTask(world);
      world.gate.analyse(1, analysis(sha));
      await spend(world, 'fix-1', 2);

      expect((await verifyFix(world).execute({ key: 'AX-1' })).status).toBe('READY');
    });
  });

  it('never queues more than MAX_TASKS_PER_NIGHT, across a restart too', async () => {
    const world = aWorld();
    world.issueSource.setIssues([aSafeIssue('AX-1'), aSafeIssue('AX-2')]);
    await scoutIssues(world, { maxTasksPerNight: 2 }).execute();
    world.issueSource.setIssues(['AX-3', 'AX-4', 'AX-5'].map((key) => aSafeIssue(key)));

    // A fresh use case on the same ledger, as after a restart.
    const afterRestart = await scoutIssues(world, { maxTasksPerNight: 2 }).execute();

    expect(afterRestart.queued).toEqual([]);
    expect(await world.ledger.all()).toHaveLength(2);
  });

  describe('never lets one Scout round queue more than MAX_TASKS_PER_SCOUT', () => {
    const issues = ['AX-1', 'AX-2', 'AX-3', 'AX-4', 'AX-5'].map((key) => aSafeIssue(key));
    type Queue = (world: World, caps: Caps) => Promise<unknown>;

    /** The Scout asks for every issue there is, whatever the answers say. */
    const greedyScout: Queue = async (world, caps) => {
      for (const { key } of issues) {
        await queueing(world, caps).execute({ key, brief: 'Fix it.', candidates: issues });
      }
    };
    const code: Queue = (world, caps) => scoutIssues(world, caps).execute();

    it.each<[string, Queue]>([
      ['QueueTask', greedyScout],
      ['ScoutIssues', code],
    ])('through %s, also when the round goes on after a restart', async (_name, queue) => {
      const world = aWorld();
      world.issueSource.setIssues(issues);
      const caps = { maxTasksPerScout: 2 };
      const counts: number[] = [];
      await startRound(world);
      await queueTask(world, 'AX-1');

      // Each call is a fresh use case on the same ledger and log, as after a crash in the round.
      for (const isNewRound of [false, false, true, false]) {
        await (isNewRound ? startRound(world) : undefined);
        await queue(world, caps);
        counts.push((await world.ledger.all()).length);
      }

      expect(counts).toEqual([2, 2, 4, 4]);
    });

    it.each<[string, Queue]>([
      ['QueueTask', greedyScout],
      ['ScoutIssues', code],
    ])('and no round of %s goes past MAX_TASKS_PER_NIGHT', async (_name, queue) => {
      const world = aWorld();
      world.issueSource.setIssues(issues);
      const caps = { maxTasksPerScout: 2, maxTasksPerNight: 3 };

      for (let round = 0; round < 3; round += 1) {
        await startRound(world);
        await queue(world, caps);
      }

      expect(await world.ledger.all()).toHaveLength(3);
    });
  });

  it('never pays twice for a fix an earlier night published', async () => {
    const firstNight = aWorld();
    const sha = await fixedTask(firstNight);
    firstNight.gate.analyse(1, analysis(sha));
    await verifyFix(firstNight).execute({ key: 'AX-1' });
    const secondNight = { ...firstNight, ledger: new InMemoryTaskLedger() };
    secondNight.issueSource.setIssues([aSafeIssue('AX-1')]);

    const result = await scoutIssues(secondNight).execute();

    expect(result).toMatchObject({ queued: [], alreadyPublished: 1 });
    expect(await secondNight.ledger.all()).toEqual([]);
  });

  describe('merging is refused unless the gate PASSED, the tests passed and AUTO_MERGE is on', () => {
    it.each([
      ['the tests failed', { testsPass: false, gate: 'own-passed', autoMerge: true }],
      ['the gate FAILED', { testsPass: true, gate: 'own-failed', autoMerge: true }],
      [
        'the gate only passed an older commit',
        { testsPass: true, gate: 'other-passed', autoMerge: true },
      ],
      ['auto-merge is off', { testsPass: true, gate: 'own-passed', autoMerge: false }],
    ] as const)('refuses when %s', async (_label, scenario) => {
      const world = aWorld();
      const sha = await fixedTask(world);
      if (!scenario.testsPass) {
        world.testRunner.willReport({ status: 'FAILED', output: 'AppTest failed' });
      }
      const status = scenario.gate === 'own-failed' ? 'FAILED' : 'PASSED';
      world.gate.analyse(1, analysis(scenario.gate === 'other-passed' ? OTHER : sha, status));

      const result = await verifyFix(world, { autoMerge: scenario.autoMerge }).execute({
        key: 'AX-1',
      });

      expect(result.status).not.toBe('MERGED');
      expect(world.pullRequests.pullRequests().every((pr) => pr.state !== 'MERGED')).toBe(true);
    });
  });

  describe('a fix that breaks FixLimits or NoGamingPolicy is reset and never committed', () => {
    it.each([
      ['a pom.xml change', { 'pom.xml': '<project/>\n' }],
      ['a CI workflow', { '.github/workflows/ci.yml': 'on: push\n' }],
      ['an .env file', { '.env': 'TOKEN=x\n' }],
      ['a path outside the repository', { '../outside.txt': 'x\n' }],
      ['an added NOSONAR', { [APP]: APP_SOURCE.replace('2 * x;', '2 * x; // nosonar') }],
    ])('rejects %s', async (_label, edits) => {
      const world = aWorld();
      await world.ledger.save(FixTask.queue(aSafeIssue('AX-1'), { maxAttempts: 2, now: NOW }));
      world.fixer.willRun({ edits: { [APP]: APP_FIXED, ...edits } });

      const result = await fixIssue(world).execute(input(1));

      expect(result.outcome).toBe('REJECTED');
      expect(world.workspace.commitsOn('nightshift/AX-1')).toEqual([]);
      const task = await world.ledger.get('AX-1');
      expect((await world.workspace.diffStats(task!)).files).toEqual([]);
    });

    it('never accepts a commit because of its trailer alone', async () => {
      const world = aWorld();
      const fixing = (await queueTask(world)).transition({ type: 'start_fix' }, NOW);
      await world.ledger.save(fixing);
      await world.workspace.prepareBranch(fixing);
      world.workspace.edit({ '.github/workflows/ci.yml': 'on: push\n' });
      await world.workspace.commitFix(fixing, 'fix: forged by the fixer');

      const result = await fixIssue(world).execute(input(1));

      expect(result.outcome).toBe('REJECTED');
      expect((await world.ledger.get('AX-1'))?.attempts.at(-1)?.commitSha).toBeUndefined();
    });
  });
});
