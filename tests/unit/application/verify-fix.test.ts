import { describe, expect, it } from 'vitest';

import { DescribeFix } from '../../../src/application/use-cases/describe-fix.ts';
import { GATE_POLL_INTERVAL_MS, VerifyFix } from '../../../src/application/use-cases/verify-fix.ts';
import {
  AttemptCommitMismatchError,
  PermanentError,
  TaskNotFoundError,
  TransientError,
} from '../../../src/domain/errors.ts';
import type { FixTaskState } from '../../../src/domain/model/fix-task.ts';
import type { QualityGate } from '../../../src/domain/ports/quality-gate.ts';
import type { Workspace } from '../../../src/domain/ports/workspace.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import { A_DESCRIPTION, taskIn } from '../../support/domain.ts';
import { FakePullRequestHost } from '../../support/fakes/fake-pull-request-host.ts';
import { InMemoryTestBaselines } from '../../support/fakes/in-memory-test-baselines.ts';
import {
  APP,
  VERIFY_DEFAULTS,
  analysis,
  aWorld,
  fixedTask,
  queueTask,
  verifyFix,
  type World,
} from '../../support/use-case-world.ts';

const OTHER = 'd'.repeat(40);
const TEN_MINUTES = 10 * 60_000;
const PR_URL = 'https://github.com/example/target/pull/1';

/** The world's workspace, with `publish` reporting another commit. */
function pushingOther(world: World): Workspace {
  const { workspace } = world;
  return {
    prepareBranch: (task) => workspace.prepareBranch(task),
    watchHiddenChanges: (task) => workspace.watchHiddenChanges(task),
    undoHiddenChanges: (task) => workspace.undoHiddenChanges(task),
    diffStats: (task) => workspace.diffStats(task),
    readFiles: (task, paths) => workspace.readFiles(task, paths),
    commitFix: (task, message) => workspace.commitFix(task, message),
    attemptCommit: (task) => workspace.attemptCommit(task),
    recordedFix: (sha) => workspace.recordedFix(sha),
    reset: (task) => workspace.reset(task),
    publish: () => Promise.resolve({ sha: OTHER, pushed: true }),
    publishedBranches: () => workspace.publishedBranches(),
  };
}

async function storedTask(world: World): Promise<FixTaskState> {
  const task = await world.ledger.get('AX-1');
  if (task === undefined) {
    throw new Error('AX-1 is not in the ledger');
  }
  return task;
}

describe('VerifyFix', () => {
  it('tests, pushes the recorded commit, opens a PR and waits for its gate', async () => {
    const world = aWorld();
    const sha = await fixedTask(world);
    world.gate.analyse(1, analysis(sha));

    const result = await verifyFix(world).execute({ key: 'AX-1' });

    expect(result).toEqual({
      key: 'AX-1',
      status: 'READY',
      pullRequestUrl: PR_URL,
      reason: undefined,
    });
    expect(world.workspace.pushes()).toEqual([{ branch: 'nightshift/AX-1', sha }]);
    expect(world.gate.queries()).toEqual([{ pr: 1, sha }]);
    expect(world.pullRequests.pullRequests()[0]?.draft).toMatchObject({
      branch: 'nightshift/AX-1',
      base: 'main',
      title: 'fix(App): add a private constructor to hide the implicit public one [java:S1118]',
    });
    expect((await storedTask(world)).pullRequestNumber).toBe(1);
    expect(world.runLog.names().slice(2)).toEqual([
      'verify.tests_passed',
      'verify.pr_opened',
      'verify.gate',
      'task.ready',
    ]);
  });

  describe('in a dry run', () => {
    it('stops after the tests: no push, no pull request, and the task stays FIXED', async () => {
      const world = aWorld();
      const sha = await fixedTask(world);
      world.gate.analyse(1, analysis(sha));

      const result = await verifyFix(world, { dryRun: true, autoMerge: true }).execute({
        key: 'AX-1',
      });

      expect(result).toMatchObject({ status: 'FIXED', pullRequestUrl: undefined });
      expect(world.workspace.pushes()).toEqual([]);
      expect(world.pullRequests.pullRequests()).toEqual([]);
      expect(world.gate.queries()).toEqual([]);
      expect(world.runLog.names().slice(2)).toEqual([
        'verify.tests_passed',
        'verify.not_published',
      ]);
    });

    it('still makes the task RETRYABLE when the tests fail', async () => {
      const world = aWorld();
      await fixedTask(world);
      world.testRunner.willReport({ status: 'FAILED', output: 'AppTest failed' });

      const result = await verifyFix(world, { dryRun: true }).execute({ key: 'AX-1' });

      expect(result.status).toBe('RETRYABLE');
    });

    it.each(['AWAITING_GATE', 'READY'] as const)(
      'asks and merges nothing for a %s task',
      async (status) => {
        const world = aWorld();
        await world.ledger.save(taskIn(status));

        const options = { dryRun: true, autoMerge: true };
        const result = await verifyFix(world, options).execute({ key: 'AX-1' });

        expect(result.status).toBe(status);
        expect(world.gate.queries()).toEqual([]);
      },
    );
  });

  it('makes the task RETRYABLE with the truncated test output, and pushes nothing', async () => {
    const world = aWorld();
    await fixedTask(world);
    world.testRunner.willReport({ status: 'FAILED', output: `AppTest failed\n${'x'.repeat(500)}` });

    const result = await verifyFix(world).execute({ key: 'AX-1' });

    expect(result.status).toBe('RETRYABLE');
    expect(result.reason).toMatch(/^The tests ended FAILED:\nAppTest failed/);
    expect(result.reason).toHaveLength(VERIFY_DEFAULTS.maxUntrustedTextChars);
    expect(world.workspace.pushes()).toEqual([]);
    expect(world.pullRequests.pullRequests()).toEqual([]);
  });

  describe('compares the test counts with the base commit', () => {
    const passed = (tests: number, skipped: number) =>
      ({ status: 'PASSED', output: '', counts: { tests, skipped } }) as const;

    /** A fixed task whose base commit has no saved counts yet. */
    async function uncounted(): Promise<{ world: World; sha: string; base: string }> {
      const world = { ...aWorld(), testBaselines: new InMemoryTestBaselines() };
      return { world, sha: await fixedTask(world), base: world.workspace.baseSha };
    }

    it.each([
      ['fewer tests ran', passed(9, 2), 'FEWER_TESTS_RUN'],
      ['more tests were skipped', passed(10, 3), 'MORE_TESTS_SKIPPED'],
    ])('hands the task to a human when %s, and pushes nothing', async (_what, after, rule) => {
      const { world, sha, base } = await uncounted();
      world.testRunner.willReportFor(base, passed(10, 2));
      world.testRunner.willReportFor(sha, after);

      const result = await verifyFix(world).execute({ key: 'AX-1' });

      expect(result.status).toBe('NEEDS_HUMAN');
      expect(result.reason).toMatch(
        /^NoGamingPolicy: .*on the base commit 10 ran and 2 were skipped/,
      );
      const events = await world.runLog.readAll();
      expect(events.find(({ event }) => event === 'verify.tests_weakened')?.data).toMatchObject({
        rules: [rule],
      });
      expect(world.workspace.pushes()).toEqual([]);
    });

    it('runs the tests of the recorded commit, and those of its base only once', async () => {
      const { world, sha, base } = await uncounted();
      const dryRun = verifyFix(world, { dryRun: true });

      await dryRun.execute({ key: 'AX-1' });
      await dryRun.execute({ key: 'AX-1' });

      expect(world.testRunner.commits()).toEqual([sha, base, sha]);
    });

    it.each(['FAILED', 'TIMED_OUT'] as const)(
      'saves no counts and blames no fix when the tests of the base end %s',
      async (status) => {
        const { world, base } = await uncounted();
        world.testRunner.willReportFor(base, {
          status,
          output: '',
          counts: { tests: 0, skipped: 0 },
        });

        const error = await rejectionOf(verifyFix(world).execute({ key: 'AX-1' }));

        expect(error).toMatchObject({ name: 'PermanentError', code: 'BASELINE_FAILED' });
        expect(await world.testBaselines.get(base)).toBeUndefined();
        expect((await storedTask(world)).status).toBe('FIXED');
        expect(world.workspace.pushes()).toEqual([]);
      },
    );
  });

  it('makes the task RETRYABLE with the failed conditions when the gate fails', async () => {
    const world = aWorld();
    const sha = await fixedTask(world);
    world.gate.analyse(1, analysis(sha, 'FAILED'));

    const result = await verifyFix(world).execute({ key: 'AX-1' });

    expect(result.status).toBe('RETRYABLE');
    expect(result.reason).toBe('The quality gate FAILED: new_coverage was 50.0 (threshold 80)');
  });

  it('names a failed condition without values as unknown', async () => {
    const world = aWorld();
    const sha = await fixedTask(world);
    world.gate.analyse(1, { sha, status: 'FAILED', failedConditions: [{ metric: 'new_bugs' }] });

    const result = await verifyFix(world).execute({ key: 'AX-1' });

    expect(result.reason).toBe('The quality gate FAILED: new_bugs was ? (threshold ?)');
  });

  it('hands the task to a human with the PR link when the gate stays PENDING', async () => {
    const world = aWorld();
    await fixedTask(world);
    const start = world.clock.now().getTime();

    const result = await verifyFix(world).execute({ key: 'AX-1' });

    expect(result.status).toBe('NEEDS_HUMAN');
    expect(result.reason).toBe(`The quality gate was still PENDING after 10 minutes: ${PR_URL}`);
    expect(world.clock.now().getTime() - start).toBe(TEN_MINUTES);
    expect(world.gate.queries()).toHaveLength(TEN_MINUTES / GATE_POLL_INTERVAL_MS + 1);
  });

  it('never reads an older commit PASSED as this commit passing', async () => {
    const world = aWorld();
    await fixedTask(world);
    world.gate.analyse(1, analysis(OTHER, 'PASSED'));

    const result = await verifyFix(world).execute({ key: 'AX-1' });

    expect(result.status).toBe('NEEDS_HUMAN');
  });

  it('waits through PENDING polls until its own commit is analysed', async () => {
    const world = aWorld();
    const sha = await fixedTask(world);
    world.gate.analyse(1, analysis(OTHER), analysis(OTHER), analysis(sha));
    const start = world.clock.now().getTime();

    const result = await verifyFix(world).execute({ key: 'AX-1' });

    expect(result.status).toBe('READY');
    expect(world.clock.now().getTime() - start).toBe(2 * GATE_POLL_INTERVAL_MS);
  });

  it('reuses the pull request that is already open for the branch', async () => {
    const world = aWorld();
    const sha = await fixedTask(world);
    const draft = { branch: 'nightshift/AX-1', base: 'main', title: 'earlier', body: '' };
    const existing = await world.pullRequests.findOrOpen(draft);
    world.gate.analyse(existing.number, analysis(sha));

    const result = await verifyFix(world).execute({ key: 'AX-1' });

    expect(result).toMatchObject({ status: 'READY', pullRequestUrl: existing.url });
    expect(world.pullRequests.pullRequests()).toHaveLength(1);
  });

  it('writes what the Fixer said about this attempt, also on a pull request it reuses', async () => {
    const world = aWorld();
    const sha = await fixedTask(world);
    await new DescribeFix(world).execute({ key: 'AX-1', attempt: 1, description: A_DESCRIPTION });
    const draft = { branch: 'nightshift/AX-1', base: 'main', title: 'earlier', body: '' };
    await world.pullRequests.findOrOpen(draft);
    world.gate.analyse(1, analysis(sha));

    await verifyFix(world).execute({ key: 'AX-1' });

    const [pr] = world.pullRequests.pullRequests();
    expect(pr?.draft.title).toBe('fix(App): add a private constructor [java:S1118]');
    expect(pr?.draft.body).toContain(`## Why it matters\n\n${A_DESCRIPTION.risk}`);
    expect(pr?.draft.body).toContain(`- \`${APP}:2-3\``);
  });

  it('goes on to the gate when GitHub refuses the new text of a pull request', async () => {
    const world = aWorld();
    const sha = await fixedTask(world);
    world.gate.analyse(1, analysis(sha));
    world.pullRequests.describe = () => Promise.reject(new PermanentError('GH_AUTH', 'HTTP 403'));

    const result = await verifyFix(world).execute({ key: 'AX-1' });

    expect(result.status).toBe('READY');
    expect(world.runLog.names()).toContain('pull_request.not_updated');
  });

  it('labels the pull request and says why when it hands the task to a person', async () => {
    const world = aWorld();
    await fixedTask(world);

    const { status } = await verifyFix(world).execute({ key: 'AX-1' });

    expect(status).toBe('NEEDS_HUMAN');
    const [pr] = world.pullRequests.pullRequests();
    expect(pr?.labels).toEqual(['needs-human']);
    expect(pr?.comments[0]).toContain('still PENDING after 10 minutes');
  });

  it('pushes and opens nothing again on a rerun', async () => {
    const world = aWorld();
    const sha = await fixedTask(world);
    world.gate.analyse(1, analysis(sha));
    await verifyFix(world).execute({ key: 'AX-1' });
    const before = await storedTask(world);

    const result = await verifyFix(world).execute({ key: 'AX-1' });

    expect(result.status).toBe('READY');
    expect(await storedTask(world)).toEqual(before);
    expect(world.workspace.pushes()).toHaveLength(1);
    expect(world.pullRequests.pullRequests()).toHaveLength(1);
  });

  it('tests the same commit again after the crew was stopped in the middle of a build', async () => {
    const world = aWorld();
    const sha = await fixedTask(world);
    world.gate.analyse(1, analysis(sha));
    const stopped = new PermanentError('INTERRUPTED', 'mvn was stopped');
    const testRunner = { run: () => Promise.reject(stopped) };

    const error = await rejectionOf(
      new VerifyFix({ ...world, testRunner }, VERIFY_DEFAULTS).execute({ key: 'AX-1' }),
    );
    const statusWhenStopped = (await storedTask(world)).status;
    const afterRestart = await verifyFix(world).execute({ key: 'AX-1' });

    expect(error).toBe(stopped);
    expect(statusWhenStopped).toBe('FIXED');
    expect(afterRestart.status).toBe('READY');
    expect((await storedTask(world)).attempts).toHaveLength(1);
  });

  it('keeps the gate deadline across a restart', async () => {
    const world = aWorld();
    await fixedTask(world);
    const crashing: QualityGate = {
      status: () => Promise.reject(new PermanentError('SONAR_AUTH', 'HTTP 401')),
    };
    await rejectionOf(
      new VerifyFix({ ...world, gate: crashing }, VERIFY_DEFAULTS).execute({ key: 'AX-1' }),
    );
    const openedAt = Date.parse((await storedTask(world)).updatedAt);
    world.clock.advance(8 * 60_000);

    const result = await verifyFix(world).execute({ key: 'AX-1' });

    expect(result.status).toBe('NEEDS_HUMAN');
    expect(world.clock.now().getTime() - openedAt).toBe(TEN_MINUTES);
  });

  it.each([
    ['a rate limit', [{ event: 'rate_limit.waiting', data: { waitMs: 8 * 60_000 } }]],
    ['an outage', [{ event: 'shift.waiting', data: {} }]],
  ])('leaves %s out of the gate deadline', async (_what, entries) => {
    const world = aWorld();
    const sha = await fixedTask(world);
    const down: QualityGate = {
      status: () => Promise.reject(new TransientError('HTTP_503', 'down')),
    };
    await rejectionOf(
      new VerifyFix({ ...world, gate: down }, VERIFY_DEFAULTS).execute({ key: 'AX-1' }),
    );
    for (const entry of entries) {
      await world.runLog.append({ level: 'warn', ...entry });
    }
    world.clock.advance(8 * 60_000);
    await world.runLog.append({ level: 'warn', event: 'shift.continued', data: {} });
    world.clock.advance(5 * 60_000);
    // Analysed only after a few more polls, well past ten minutes on the clock.
    world.gate.analyse(1, analysis(OTHER), analysis(OTHER), analysis(OTHER), analysis(sha));

    expect((await verifyFix(world).execute({ key: 'AX-1' })).status).toBe('READY');
  });

  it('refuses when the branch does not hold the recorded commit', async () => {
    const world = aWorld();
    await fixedTask(world);
    const stored = await storedTask(world);
    const attempts = stored.attempts.map((attempt) => ({ ...attempt, commitSha: OTHER }));
    await world.ledger.save({ ...stored, attempts });

    const error = await rejectionOf(verifyFix(world).execute({ key: 'AX-1' }));

    expect(error).toBeInstanceOf(AttemptCommitMismatchError);
    expect(world.testRunner.runs).toBe(0);
  });

  it('refuses to go on when the push reports another commit', async () => {
    const world = aWorld();
    await fixedTask(world);
    const verify = new VerifyFix({ ...world, workspace: pushingOther(world) }, VERIFY_DEFAULTS);

    const error = await rejectionOf(verify.execute({ key: 'AX-1' }));

    expect(error).toBeInstanceOf(AttemptCommitMismatchError);
    expect(world.pullRequests.pullRequests()).toEqual([]);
  });

  it('merges a passed fix when auto-merge is on', async () => {
    const world = aWorld();
    const sha = await fixedTask(world);
    world.gate.analyse(1, analysis(sha));

    const result = await verifyFix(world, { autoMerge: true }).execute({ key: 'AX-1' });

    expect(result.status).toBe('MERGED');
    expect(world.pullRequests.pullRequests()[0]?.state).toBe('MERGED');
  });

  it('leaves a passed fix READY for a human when auto-merge is off', async () => {
    const world = aWorld();
    const sha = await fixedTask(world);
    world.gate.analyse(1, analysis(sha));

    await verifyFix(world).execute({ key: 'AX-1' });

    expect(world.pullRequests.pullRequests()[0]?.state).toBe('OPEN');
  });

  it('does not merge when the gate check before the merge is not PASSED for the commit', async () => {
    const world = aWorld();
    const sha = await fixedTask(world);
    world.gate.analyse(1, analysis(sha), analysis(OTHER));

    const result = await verifyFix(world, { autoMerge: true }).execute({ key: 'AX-1' });

    expect(result.status).toBe('READY');
    expect(world.pullRequests.pullRequests()[0]?.state).toBe('OPEN');
    expect(world.runLog.names()).toContain('verify.merge_refused');
  });

  it('completes a merge that happened before a crash', async () => {
    const world = aWorld();
    const sha = await fixedTask(world);
    world.gate.analyse(1, analysis(sha));
    await verifyFix(world).execute({ key: 'AX-1' });
    await world.pullRequests.merge(1, sha);

    const result = await verifyFix(world, { autoMerge: true }).execute({ key: 'AX-1' });

    expect(result.status).toBe('MERGED');
  });

  it('hands a merge conflict to a human', async () => {
    const world = aWorld();
    const sha = await fixedTask(world);
    world.gate.analyse(1, analysis(sha));
    world.pullRequests.conflict(1);

    const result = await verifyFix(world, { autoMerge: true }).execute({ key: 'AX-1' });

    expect(result.status).toBe('NEEDS_HUMAN');
    expect(result.reason).toBe(`The merge was refused (MERGE_CONFLICT): ${PR_URL}`);
  });

  it('hands a merge the branch rules block to a human', async () => {
    const world = aWorld();
    const sha = await fixedTask(world);
    world.gate.analyse(1, analysis(sha));
    world.pullRequests.block(1);

    const result = await verifyFix(world, { autoMerge: true }).execute({ key: 'AX-1' });

    expect(result.status).toBe('NEEDS_HUMAN');
    expect(result.reason).toBe(`The merge was refused (MERGE_BLOCKED): ${PR_URL}`);
  });

  it('merges nothing and asks a human when a commit was pushed after the verified one', async () => {
    const world = aWorld();
    const sha = await fixedTask(world);
    world.gate.analyse(1, analysis(sha));
    await verifyFix(world).execute({ key: 'AX-1' });
    const moved = new FakePullRequestHost(() => OTHER);
    await moved.findOrOpen(world.pullRequests.pullRequests()[0]!.draft);

    const verify = new VerifyFix(
      { ...world, pullRequests: moved },
      { ...VERIFY_DEFAULTS, autoMerge: true },
    );
    const result = await verify.execute({ key: 'AX-1' });

    expect(result.status).toBe('NEEDS_HUMAN');
    expect(result.reason).toContain('(HEAD_MOVED)');
    expect(moved.pullRequests()[0]?.state).toBe('OPEN');
  });

  it.each([
    ['with its line', {}, '`src/main/java/App.java`, line 10'],
    ['without a line', { line: undefined }, '`src/main/java/App.java`'],
    ['in a code span', { component: 'src/`@org` App.java' }, "`src/'@org' App.java`, line 10"],
  ])('names the place of the issue in the pull request %s', async (_what, overrides, place) => {
    const world = aWorld();
    await fixedTask(world);
    const stored = await storedTask(world);
    await world.ledger.save({ ...stored, issue: { ...stored.issue, ...overrides } });

    await verifyFix(world).execute({ key: 'AX-1' });

    const lines = world.pullRequests.pullRequests()[0]!.draft.body.split('\n');
    expect(lines).toContain(`- **Where:** ${place}`);
  });

  it('hands a closed pull request to a human', async () => {
    const world = aWorld();
    const sha = await fixedTask(world);
    world.gate.analyse(1, analysis(sha));
    await verifyFix(world).execute({ key: 'AX-1' });
    await world.pullRequests.close(1, 'closed by a reviewer');

    const result = await verifyFix(world, { autoMerge: true }).execute({ key: 'AX-1' });

    expect(result.reason).toContain('(PR_CLOSED)');
  });

  it('throws any other merge error on', async () => {
    const world = aWorld();
    const sha = await fixedTask(world);
    world.gate.analyse(1, analysis(sha));
    await verifyFix(world).execute({ key: 'AX-1' });
    await world.ledger.save({ ...(await storedTask(world)), pullRequestNumber: 99 });
    world.gate.analyse(99, analysis(sha));

    const error = await rejectionOf(verifyFix(world, { autoMerge: true }).execute({ key: 'AX-1' }));

    expect(error).toMatchObject({ code: 'PR_NOT_FOUND' });
  });

  it('does nothing for a task that is not ready to verify', async () => {
    const world = aWorld();
    await queueTask(world);

    const result = await verifyFix(world).execute({ key: 'AX-1' });

    expect(result.status).toBe('QUEUED');
    expect(world.testRunner.runs).toBe(0);
  });

  it('throws TaskNotFoundError for an unknown key', async () => {
    const error = await rejectionOf(verifyFix(aWorld()).execute({ key: 'AX-404' }));

    expect(error).toBeInstanceOf(TaskNotFoundError);
  });
});
