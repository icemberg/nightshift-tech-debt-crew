import { describe, expect, it } from 'vitest';

import { FixIssue } from '../../../src/application/use-cases/fix-issue.ts';
import { PermanentError, TaskNotFoundError, TransientError } from '../../../src/domain/errors.ts';
import type { CodeFixer } from '../../../src/domain/ports/code-fixer.ts';
import type { Workspace } from '../../../src/domain/ports/workspace.ts';
import { TRUNCATION_MARKER } from '../../../src/domain/policies/untrusted-text.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import { drive, NOW } from '../../support/domain.ts';
import {
  APP,
  APP_FIXED,
  APP_SOURCE,
  FIX_DEFAULTS,
  aWorld,
  fixIssue,
  queueTask,
  spend,
  type World,
} from '../../support/use-case-world.ts';

const BRIEF = 'Add a private constructor to App.';
const TO_GATE = ['start_fix', 'fix_committed', 'pr_opened'] as const;
const NOSONAR_EDIT = APP_SOURCE.replace('return 2 * x;', 'return 2 * x; // NOSONAR');
const transient = (): TransientError => new TransientError('TIRION_RETRY', 'exit 75');

async function fixedWorld(): Promise<World> {
  const world = aWorld();
  await queueTask(world);
  return world;
}

describe('FixIssue', () => {
  it('commits a clean fix and records the commit on the attempt', async () => {
    const world = await fixedWorld();
    world.fixer.willRun({ edits: { [APP]: APP_FIXED } });

    const result = await fixIssue(world).execute({ key: 'AX-1', brief: BRIEF, attempt: 1 });

    const [commit] = world.workspace.commitsOn('nightshift/AX-1');
    expect(result).toMatchObject({
      status: 'FIXED',
      outcome: 'COMMITTED',
      commitSha: commit?.sha,
      changedFiles: [APP],
      summary: 'Fixed the issue.',
    });
    expect(commit?.message).toContain('fix: java:S1118 (AX-1)');
    expect((await world.ledger.get('AX-1'))?.attempts.at(-1)).toMatchObject({
      commitSha: commit?.sha,
      changedFiles: [APP],
    });
    expect(world.runLog.names()).toEqual(['fix.started', 'fix.completed']);
  });

  it('returns the same commit on a rerun, with no second fixer call', async () => {
    const world = await fixedWorld();
    world.fixer.willRun({ edits: { [APP]: APP_FIXED } });
    const first = await fixIssue(world).execute({ key: 'AX-1', brief: BRIEF, attempt: 1 });

    const second = await fixIssue(world).execute({ key: 'AX-1', brief: BRIEF, attempt: 1 });

    expect(second).toEqual({ ...first, outcome: 'ALREADY_DONE', summary: undefined });
    expect(world.fixer.requests()).toHaveLength(1);
    expect(world.workspace.commitsOn('nightshift/AX-1')).toHaveLength(1);
  });

  it('resumes a fix that committed before the crash, without calling the fixer', async () => {
    const world = aWorld();
    const fixing = (await queueTask(world)).transition({ type: 'start_fix' }, NOW);
    await world.ledger.save(fixing);
    // The last run committed, then died before the ledger recorded the commit.
    await world.workspace.prepareBranch(fixing);
    world.workspace.writeFile(APP, APP_FIXED);
    const sha = await world.workspace.commitFix(fixing, 'fix: java:S1118 (AX-1)');

    const result = await fixIssue(world).execute({ key: 'AX-1', brief: BRIEF, attempt: 1 });

    expect(result).toMatchObject({ status: 'FIXED', outcome: 'COMMITTED', commitSha: sha });
    expect(world.fixer.requests()).toEqual([]);
    expect(world.workspace.commitsOn('nightshift/AX-1')).toHaveLength(1);
    expect((await world.ledger.get('AX-1'))?.attempts.at(-1)?.changedFiles).toEqual([APP]);
  });

  it.each([
    ['hides the issue', { [APP]: NOSONAR_EDIT }, 'NEEDS_HUMAN', /^NoGamingPolicy: .*NOSONAR/],
    ['breaks the limits', { 'pom.xml': '<project/>\n' }, 'SKIPPED', /^FixLimits: "pom.xml"/],
  ] as const)(
    'rejects a commit found after a crash that %s',
    async (_what, edits, status, reason) => {
      const world = aWorld();
      const fixing = (await queueTask(world)).transition({ type: 'start_fix' }, NOW);
      await world.ledger.save(fixing);
      // The trailer alone proves nothing: the fixer can write the same one into its own commit.
      await world.workspace.prepareBranch(fixing);
      world.workspace.edit(edits);
      await world.workspace.commitFix(fixing, 'fix: java:S1118 (AX-1)');

      const result = await fixIssue(world).execute({ key: 'AX-1', brief: BRIEF, attempt: 1 });

      expect(result).toMatchObject({ status, outcome: 'REJECTED', commitSha: undefined });
      expect(result.reason).toMatch(reason);
      expect(world.fixer.requests()).toEqual([]);
    },
  );

  it('fails the attempt when the commit found after a crash changed no file', async () => {
    const world = aWorld();
    await world.ledger.save((await queueTask(world)).transition({ type: 'start_fix' }, NOW));
    const found = { sha: 'a'.repeat(40), parent: 'b'.repeat(40), diff: { files: [] } };
    const workspace: Workspace = {
      prepareBranch: (task) => world.workspace.prepareBranch(task),
      watchHiddenChanges: (task) => world.workspace.watchHiddenChanges(task),
      undoHiddenChanges: (task) => world.workspace.undoHiddenChanges(task),
      diffStats: (task) => world.workspace.diffStats(task),
      readFiles: (task, paths) => world.workspace.readFiles(task, paths),
      commitFix: (task, message) => world.workspace.commitFix(task, message),
      attemptCommit: () => Promise.resolve(found),
      recordedFix: (sha) => world.workspace.recordedFix(sha),
      reset: (task) => world.workspace.reset(task),
      publish: (task) => world.workspace.publish(task),
      publishedBranches: () => world.workspace.publishedBranches(),
    };

    const result = await new FixIssue({ ...world, workspace }, FIX_DEFAULTS).execute({
      key: 'AX-1',
      brief: BRIEF,
      attempt: 1,
    });

    expect(result).toMatchObject({
      status: 'RETRYABLE',
      outcome: 'FAILED',
      reason: 'The commit found for this attempt changed no file',
    });
  });

  it.each(['FAILED', 'TIMED_OUT'] as const)(
    'resets the tree and makes the task RETRYABLE when the fixer ends %s',
    async (status) => {
      const world = await fixedWorld();
      world.fixer.willRun({ outcome: { status, summary: 'gave up' }, edits: { [APP]: 'broken' } });

      const result = await fixIssue(world).execute({ key: 'AX-1', brief: BRIEF, attempt: 1 });

      expect(result).toMatchObject({ status: 'RETRYABLE', outcome: 'FAILED' });
      expect(result.reason).toBe(`The fixer ended ${status}: gave up`);
      expect(world.workspace.readFile(APP)).toBe(APP_SOURCE);
    },
  );

  it('resets and hands the task to a human when the fixer refuses, with no retry', async () => {
    const world = await fixedWorld();
    world.fixer.willRun({
      outcome: { status: 'REFUSED', summary: 'z'.repeat(1_000) },
      edits: { [APP]: 'half done' },
    });

    const result = await fixIssue(world).execute({ key: 'AX-1', brief: BRIEF, attempt: 1 });

    expect(result).toMatchObject({ status: 'NEEDS_HUMAN', outcome: 'REFUSED' });
    expect(result.reason).toMatch(/^The fixer refused the task: z/);
    expect(result.reason).toHaveLength(FIX_DEFAULTS.maxUntrustedTextChars);
    expect(world.workspace.readFile(APP)).toBe(APP_SOURCE);
    expect(world.fixer.requests()).toHaveLength(1);
    expect(world.runLog.names()).toEqual(['fix.started', 'fix.refused', 'task.needs_human']);
  });

  it('makes the task RETRYABLE when the fixer changed nothing', async () => {
    const world = await fixedWorld();
    world.fixer.willRun({ outcome: { status: 'COMPLETED', summary: 'done' } });

    const result = await fixIssue(world).execute({ key: 'AX-1', brief: BRIEF, attempt: 1 });

    expect(result).toMatchObject({
      status: 'RETRYABLE',
      reason: 'The fixer changed no file: done',
    });
  });

  it('resets a fix over the limits and skips the task', async () => {
    const world = await fixedWorld();
    world.fixer.willRun({ edits: { [APP]: APP_FIXED, 'pom.xml': '<project/>\n' } });

    const result = await fixIssue(world).execute({ key: 'AX-1', brief: BRIEF, attempt: 1 });

    expect(result).toMatchObject({ status: 'SKIPPED', outcome: 'REJECTED' });
    expect(result.reason).toContain('FixLimits: "pom.xml"');
    expect(world.workspace.readFile('pom.xml')).toBeUndefined();
    expect(world.workspace.commitsOn('nightshift/AX-1')).toEqual([]);
  });

  it('resets a gaming fix and hands the task to a human', async () => {
    const world = await fixedWorld();
    world.fixer.willRun({ edits: { [APP]: NOSONAR_EDIT } });

    const result = await fixIssue(world).execute({ key: 'AX-1', brief: BRIEF, attempt: 1 });

    expect(result).toMatchObject({ status: 'NEEDS_HUMAN', outcome: 'REJECTED' });
    expect(result.reason).toMatch(/^NoGamingPolicy: .*NOSONAR/);
    expect(world.workspace.readFile(APP)).toBe(APP_SOURCE);
    expect(world.workspace.commitsOn('nightshift/AX-1')).toEqual([]);
    expect(world.runLog.names()).toEqual(['fix.started', 'fix.rejected', 'task.needs_human']);
  });

  it('hands a fix that breaks both policies to a human and names every violation', async () => {
    const world = await fixedWorld();
    world.fixer.willRun({ edits: { [APP]: NOSONAR_EDIT, '.env': 'TOKEN=x\n' } });

    const result = await fixIssue(world).execute({ key: 'AX-1', brief: BRIEF, attempt: 1 });

    expect(result.status).toBe('NEEDS_HUMAN');
    expect(result.reason).toContain('NoGamingPolicy: ');
    expect(result.reason).toContain('FixLimits: ".env"');
  });

  it('hands the task to a human when the fixer changed git settings, whatever it says', async () => {
    const world = await fixedWorld();
    world.fixer.willRun({
      gitSettings: ['.git/config'],
      ignoredFiles: ['a.log'],
      outcome: { status: 'FAILED', summary: 'gave up' },
    });

    const result = await fixIssue(world).execute({ key: 'AX-1', brief: BRIEF, attempt: 1 });

    expect(result).toMatchObject({ status: 'NEEDS_HUMAN', outcome: 'REJECTED' });
    expect(result.reason).toContain(
      'git\'s own settings, which a diff does not show: ".git/config"',
    );
    const rejected = (await world.runLog.readAll()).find(({ event }) => event === 'fix.rejected');
    expect(rejected?.data).toMatchObject({ rules: ['GIT_TAMPERED'] });
  });

  it('sends a fix that made ignored files back, and names them', async () => {
    const world = await fixedWorld();
    const ignoredFiles = Array.from({ length: 12 }, (_, n) => `${String(n)}.log`);
    world.fixer.willRun({ edits: { [APP]: APP_FIXED }, ignoredFiles });

    const result = await fixIssue(world, { maxUntrustedTextChars: 1_000 }).execute({
      key: 'AX-1',
      brief: BRIEF,
      attempt: 1,
    });

    expect(result).toMatchObject({ status: 'RETRYABLE', outcome: 'REJECTED' });
    expect(result.reason).toContain('files that git ignores');
    expect(result.reason).toContain('"0.log"');
    expect(result.reason).toContain('"9.log" and 2 more');
    expect(world.workspace.commitsOn('nightshift/AX-1')).toEqual([]);
  });

  it('remembers what a failed try of the fixer changed beside the diff', async () => {
    const world = await fixedWorld();
    world.fixer.willRun(
      { error: transient(), gitSettings: ['.git/info/exclude'] },
      { edits: { [APP]: APP_FIXED } },
    );

    const result = await fixIssue(world).execute({ key: 'AX-1', brief: BRIEF, attempt: 1 });

    expect(result.status).toBe('NEEDS_HUMAN');
    expect(result.reason).toContain('.git/info/exclude');
  });

  it('sends a fix that leaves the file of the issue alone back', async () => {
    const world = await fixedWorld();
    world.fixer.willRun({ edits: { 'src/main/java/Other.java': 'class Other {}\n' } });

    const result = await fixIssue(world).execute({ key: 'AX-1', brief: BRIEF, attempt: 1 });

    expect(result).toMatchObject({ status: 'RETRYABLE', outcome: 'REJECTED' });
    expect(result.reason).toContain(`The fix does not change "${APP}", where the issue is`);
  });

  it('hands the task to a human when its last attempt is sent back', async () => {
    const world = aWorld();
    await queueTask(world, 'AX-1', 1);
    world.fixer.willRun({ edits: { 'src/main/java/Other.java': 'class Other {}\n' } });

    const result = await fixIssue(world).execute({ key: 'AX-1', brief: BRIEF, attempt: 1 });

    expect(result.status).toBe('NEEDS_HUMAN');
    expect(result.reason).toMatch(/^Attempts exhausted \(1 of 1\)/);
  });

  it('retries a transient fixer failure from a clean tree', async () => {
    const world = await fixedWorld();
    let calls = 0;
    const flaky: CodeFixer = {
      fix: (request) => {
        calls += 1;
        if (calls === 1) {
          world.workspace.writeFile('half-done.txt', 'x');
          return Promise.reject(transient());
        }
        return world.fixer.fix(request);
      },
    };
    world.fixer.willRun({ edits: { [APP]: APP_FIXED } });

    const result = await new FixIssue({ ...world, fixer: flaky }, FIX_DEFAULTS).execute({
      key: 'AX-1',
      brief: BRIEF,
      attempt: 1,
    });

    expect(result.status).toBe('FIXED');
    expect((await world.ledger.get('AX-1'))?.attempts.at(-1)?.changedFiles).toEqual([APP]);
    expect(world.runLog.names()).toContain('retry.scheduled');
  });

  it('throws after three transient failures and leaves the task FIXING', async () => {
    const world = await fixedWorld();
    world.fixer.willRun({ error: transient() }, { error: transient() }, { error: transient() });

    const error = await rejectionOf(
      fixIssue(world).execute({ key: 'AX-1', brief: BRIEF, attempt: 1 }),
    );

    expect(error).toBeInstanceOf(TransientError);
    expect(world.fixer.requests()).toHaveLength(3);
    expect((await world.ledger.get('AX-1'))?.status).toBe('FIXING');
  });

  it('goes on with the same attempt after the crew was stopped in the middle of a fix', async () => {
    const world = await fixedWorld();
    const stopped = new PermanentError('INTERRUPTED', 'tirion was stopped');
    world.fixer.willRun({ error: stopped }, { edits: { [APP]: APP_FIXED } });
    const input = { key: 'AX-1', brief: BRIEF, attempt: 1 };

    const error = await rejectionOf(fixIssue(world).execute(input));
    const afterRestart = await fixIssue(world).execute(input);

    expect(error).toBe(stopped);
    expect(afterRestart).toMatchObject({ status: 'FIXED', outcome: 'COMMITTED' });
    expect((await world.ledger.get('AX-1'))?.attempts).toHaveLength(1);
  });

  it('truncates the brief and the feedback before they reach the fixer', async () => {
    const world = await fixedWorld();
    world.fixer.willRun({ outcome: { status: 'FAILED', summary: 'y'.repeat(1_000) } });
    await fixIssue(world).execute({ key: 'AX-1', brief: 'x'.repeat(1_000), attempt: 1 });
    world.fixer.willRun({ edits: { [APP]: APP_FIXED } });

    await fixIssue(world).execute({ key: 'AX-1', brief: 'x'.repeat(1_000), attempt: 2 });

    const [first, second] = world.fixer.requests();
    expect(first?.brief).toHaveLength(FIX_DEFAULTS.maxUntrustedTextChars);
    expect(first?.brief.endsWith(TRUNCATION_MARKER)).toBe(true);
    expect(second?.feedback).toHaveLength(FIX_DEFAULTS.maxUntrustedTextChars);
  });

  it('starts the next attempt of a RETRYABLE task with the last feedback', async () => {
    const world = await fixedWorld();
    world.fixer.willRun({ outcome: { status: 'FAILED', summary: 'NPE' } });
    await fixIssue(world).execute({ key: 'AX-1', brief: BRIEF, attempt: 1 });
    world.fixer.willRun({ edits: { [APP]: APP_FIXED } });

    const result = await fixIssue(world).execute({ key: 'AX-1', brief: BRIEF, attempt: 2 });

    expect(result.status).toBe('FIXED');
    expect(world.fixer.requests().at(-1)?.feedback).toBe('The fixer ended FAILED: NPE');
    expect((await world.ledger.get('AX-1'))?.attempts.map((attempt) => attempt.number)).toEqual([
      1, 2,
    ]);
  });

  it('starts no new attempt when the attempt asked for has already ended', async () => {
    const world = await fixedWorld();
    world.fixer.willRun({ outcome: { status: 'FAILED', summary: 'NPE' } });
    await fixIssue(world).execute({ key: 'AX-1', brief: BRIEF, attempt: 1 });

    const replay = await fixIssue(world).execute({ key: 'AX-1', brief: BRIEF, attempt: 1 });

    expect(replay).toMatchObject({ status: 'RETRYABLE', outcome: 'ALREADY_DONE' });
    expect(world.fixer.requests()).toHaveLength(1);
  });

  it('hands the task to a human when its last attempt fails', async () => {
    const world = aWorld();
    await queueTask(world, 'AX-1', 1);
    world.fixer.willRun({ outcome: { status: 'FAILED', summary: 'NPE' } });

    const result = await fixIssue(world).execute({ key: 'AX-1', brief: BRIEF, attempt: 1 });

    expect(result.status).toBe('NEEDS_HUMAN');
    expect(result.reason).toMatch(/^Attempts exhausted \(1 of 1\)/);
  });

  it('starts no attempt once the budget is reached', async () => {
    const world = await fixedWorld();
    await spend(world, 'scout', 5);

    const result = await fixIssue(world).execute({ key: 'AX-1', brief: BRIEF, attempt: 1 });

    expect(result).toMatchObject({ status: 'QUEUED', outcome: 'BUDGET_REACHED' });
    expect(world.fixer.requests()).toEqual([]);
  });

  it('says so on the pull request of the first attempt when the second one ends with a person', async () => {
    const world = await fixedWorld();
    await world.pullRequests.findOrOpen({
      branch: 'nightshift/AX-1',
      base: 'main',
      title: '',
      body: '',
    });
    await world.ledger.save(drive(await queueTask(world), [...TO_GATE, 'gate_failed']));
    world.fixer.willRun({ outcome: { status: 'FAILED', summary: 'NPE' } });

    const result = await fixIssue(world).execute({ key: 'AX-1', brief: BRIEF, attempt: 2 });

    expect(result.status).toBe('NEEDS_HUMAN');
    const [pr] = world.pullRequests.pullRequests();
    expect(pr?.labels).toEqual(['needs-human']);
    expect(pr?.comments[0]).toContain('nightshift-handover AX-1/2');
  });

  it('throws TaskNotFoundError for an unknown key', async () => {
    const error = await rejectionOf(
      fixIssue(aWorld()).execute({ key: 'AX-404', brief: BRIEF, attempt: 1 }),
    );

    expect(error).toBeInstanceOf(TaskNotFoundError);
  });
});
