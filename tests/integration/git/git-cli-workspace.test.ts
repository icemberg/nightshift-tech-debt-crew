import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import type { FixTask, FixTaskState } from '../../../src/domain/model/fix-task.ts';
import { GitCliWorkspace } from '../../../src/infrastructure/git/git-cli-workspace.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import { NOW, drive, taskIn } from '../../support/domain.ts';
import { gitWorkspace, trailerOf } from '../../support/git-workspace.ts';
import { fileExists, makeExecutable, readText, writeText } from '../../support/harness-fs.ts';
import { ScriptedRunner } from '../../support/scripted-runner.ts';
import { TempGitRepo } from '../../support/temp-git-repo.ts';

const APP = 'src/App.java';
const FIXED = 'class App {\n  long count;\n}\n';
const ORIGINAL = 'class App {\n  int count;\n}\n';
const FILES = { [APP]: ORIGINAL, '.gitignore': 'target/\n' };
const FIRST = taskIn('FIXING');
const SECOND = drive(FIRST, ['fix_failed', 'retry', 'start_fix']);

describe('GitCliWorkspace', { timeout: 90_000 }, () => {
  let current: TempGitRepo | undefined;

  afterEach(() => {
    current?.cleanup();
    current = undefined;
  }, 60_000);

  async function aRepo(): Promise<TempGitRepo> {
    current = await TempGitRepo.create({ files: FILES });
    return current;
  }

  async function commitAs(repo: TempGitRepo, ...message: string[]): Promise<string> {
    await repo.git(['add', '--all']);
    await repo.git(['commit', '--quiet', ...message.flatMap((part) => ['-m', part])]);
    return sha(repo, 'HEAD');
  }

  async function sha(repo: TempGitRepo, name: string): Promise<string> {
    return (await repo.git(['rev-parse', name])).trim();
  }

  it('gives the text of no file before the diff was checked', async () => {
    const workspace = gitWorkspace(await aRepo());
    await workspace.prepareBranch(FIRST);

    expect(await rejectionOf(workspace.readFiles(FIRST, [APP]))).toMatchObject({
      code: 'NOTHING_CHECKED',
    });
  });

  describe('prepareBranch', () => {
    it.each([
      ['an edited file', APP],
      ['an untracked file', 'notes.txt'],
    ])('refuses a clone with %s on your own branch, and keeps it', async (_what, path) => {
      const repo = await aRepo();
      repo.writeFile(path, 'my own work\n');

      const error = await rejectionOf(gitWorkspace(repo).prepareBranch(FIRST));

      expect(error).toMatchObject({ code: 'WORKTREE_DIRTY' });
      expect(readText(join(repo.workDir, path))).toBe('my own work\n');
      expect((await repo.git(['symbolic-ref', '--short', 'HEAD'])).trim()).toBe('main');
    });

    it('refuses a detached HEAD with uncommitted work', async () => {
      const repo = await aRepo();
      await repo.git(['checkout', '--quiet', '--detach']);
      repo.writeFile(APP, 'my own work\n');

      expect(await rejectionOf(gitWorkspace(repo).prepareBranch(FIRST))).toMatchObject({
        code: 'WORKTREE_DIRTY',
        message: expect.stringContaining('a detached HEAD') as unknown,
      });
    });

    it('starts from the newest default branch on the remote and leaves yours alone', async () => {
      const repo = await aRepo();
      const yours = await sha(repo, 'main');
      repo.writeFile('new.txt', 'from a colleague\n');
      const newest = await commitAs(repo, 'feat: newer');
      await repo.git(['push', '--quiet', 'origin', 'main']);
      await repo.git(['reset', '--quiet', '--hard', yours]);
      await repo.git(['update-ref', 'refs/remotes/origin/main', yours]);

      await gitWorkspace(repo).prepareBranch(FIRST);

      expect(await sha(repo, 'nightshift/AX-1')).toBe(newest);
      expect(await sha(repo, 'main')).toBe(yours);
      expect(fileExists(join(repo.workDir, 'new.txt'))).toBe(true);
    });

    it('clears what a crash left on a crew branch, but keeps ignored files', async () => {
      const repo = await aRepo();
      await repo.git(['switch', '--quiet', '--create', 'nightshift/AX-0']);
      repo.writeFile(APP, 'half done\n');
      repo.writeFile('left/over.txt', 'x\n');
      repo.writeFile('target/App.class', 'compiled');
      await repo.git(['init', '--quiet', 'nested']);

      await gitWorkspace(repo).prepareBranch(FIRST);

      expect(readText(join(repo.workDir, APP))).toBe(ORIGINAL);
      expect(fileExists(join(repo.workDir, 'left'))).toBe(false);
      expect(fileExists(join(repo.workDir, 'nested'))).toBe(false);
      expect(fileExists(join(repo.workDir, 'target', 'App.class'))).toBe(true);
    });

    it('keeps the commit of the same attempt after a restart', async () => {
      const repo = await aRepo();
      const before = gitWorkspace(repo);
      await before.prepareBranch(FIRST);
      repo.writeFile(APP, FIXED);
      const commit = await before.commitFix(FIRST, 'fix: it');

      const restarted = gitWorkspace(repo);
      await restarted.prepareBranch(FIRST);

      expect(await restarted.attemptCommit(FIRST)).toMatchObject({
        sha: commit,
        diff: { files: [{ path: APP, addedLines: ['  long count;'] }] },
      });
      expect(await restarted.commitFix(FIRST, 'fix: again')).toBe(commit);
    });

    it.each<[string, (repo: TempGitRepo) => Promise<unknown>]>([
      ['another attempt', (repo) => commitAs(repo, 'fix: it', trailerOf(SECOND))],
      [
        'two attempts',
        (repo) => commitAs(repo, 'fix: it', `${trailerOf(FIRST)}\n${trailerOf(SECOND)}`),
      ],
      ['the trailer only in its text', (repo) => commitAs(repo, trailerOf(FIRST), 'and more text')],
      [
        'a commit below it that is not on the default branch',
        async (repo) => {
          await commitAs(repo, 'feat: smuggled in');
          repo.writeFile('b.txt', 'x\n');
          await commitAs(repo, 'fix: it', trailerOf(FIRST));
        },
      ],
    ])('does not keep a commit that names %s', async (_what, forge) => {
      const repo = await aRepo();
      await repo.git(['switch', '--quiet', '--create', 'nightshift/AX-1']);
      repo.writeFile('a.txt', 'x\n');
      await forge(repo);

      const workspace = gitWorkspace(repo);
      await workspace.prepareBranch(FIRST);

      expect(await workspace.attemptCommit(FIRST)).toBeUndefined();
      expect(await sha(repo, 'nightshift/AX-1')).toBe(await sha(repo, 'main'));
    });

    it('reports a missing remote as permanent', async () => {
      const repo = await aRepo();
      await repo.git(['remote', 'set-url', 'origin', join(repo.root, 'gone.git')]);

      expect(await rejectionOf(gitWorkspace(repo).prepareBranch(FIRST))).toMatchObject({
        code: 'GIT_REMOTE_NOT_FOUND',
      });
    });
  });

  describe('diffStats after the fixer ran git itself', () => {
    it.each<[string, (repo: TempGitRepo) => Promise<unknown>]>([
      ['committed its change', (repo) => commitAs(repo, 'fix: mine', trailerOf(FIRST))],
      [
        'committed on a branch of its own',
        async (repo) => {
          await repo.git(['switch', '--quiet', '--create', 'elsewhere']);
          await commitAs(repo, 'fix: elsewhere');
        },
      ],
      [
        'detached HEAD and moved the branch',
        async (repo) => {
          const commit = await commitAs(repo, 'fix: mine');
          await repo.git(['checkout', '--quiet', '--detach']);
          await repo.git(['update-ref', 'refs/heads/nightshift/AX-1', commit]);
        },
      ],
      [
        'marked the file assume-unchanged',
        (repo) => repo.git(['update-index', '--assume-unchanged', APP]),
      ],
      [
        'marked the file skip-worktree',
        (repo) => repo.git(['update-index', '--skip-worktree', APP]),
      ],
      ['staged it', (repo) => repo.git(['add', '--all'])],
    ])('still shows the change when it %s', async (_what, act) => {
      const repo = await aRepo();
      const workspace = gitWorkspace(repo);
      await workspace.prepareBranch(FIRST);
      repo.writeFile(APP, FIXED);
      await act(repo);

      const { files } = await workspace.diffStats(FIRST);

      expect(files).toMatchObject([
        { path: APP, addedLines: ['  long count;'], removedLines: ['  int count;'] },
      ]);
      const commit = await workspace.commitFix(FIRST, 'fix: it');
      expect(await sha(repo, 'nightshift/AX-1')).toBe(commit);
      expect(await repo.commitCount('main..nightshift/AX-1')).toBe(1);
    });

    it('shows what will be pushed, not the stand-in of a git replace', async () => {
      const repo = await aRepo();
      const workspace = gitWorkspace(repo);
      await workspace.prepareBranch(FIRST);
      repo.writeFile(APP, 'class App {\n  int count; // NOSONAR\n}\n');
      const real = (await repo.git(['hash-object', '-w', APP])).trim();
      repo.writeFile('harmless.txt', FIXED);
      const standIn = (await repo.git(['hash-object', '-w', 'harmless.txt'])).trim();
      repo.deleteFile('harmless.txt');
      await repo.git(['replace', real, standIn]);

      expect((await workspace.diffStats(FIRST)).files).toMatchObject([
        { path: APP, addedLines: ['  int count; // NOSONAR'] },
      ]);
    });

    it('shows a repository it created as a submodule', async () => {
      const repo = await aRepo();
      const workspace = gitWorkspace(repo);
      await workspace.prepareBranch(FIRST);
      await repo.git(['init', '--quiet', 'nested']);
      await repo.git(['-C', 'nested', 'commit', '--quiet', '--allow-empty', '-m', 'x']);

      expect((await workspace.diffStats(FIRST)).files).toMatchObject([
        { path: 'nested', kind: 'submodule' },
      ]);
    });

    it('reset removes its commits too', async () => {
      const repo = await aRepo();
      const workspace = gitWorkspace(repo);
      await workspace.prepareBranch(FIRST);
      repo.writeFile(APP, FIXED);
      await commitAs(repo, 'fix: mine', trailerOf(FIRST));

      await workspace.reset(FIRST);

      expect(await sha(repo, 'nightshift/AX-1')).toBe(await sha(repo, 'main'));
      expect(readText(join(repo.workDir, APP))).toBe(ORIGINAL);
    });
  });

  describe('commitFix', () => {
    it('commits with the trailer and your git identity, and runs no hook', async () => {
      const repo = await aRepo();
      for (const hook of ['post-checkout', 'pre-commit', 'reference-transaction', 'pre-push']) {
        const path = join(repo.workDir, '.git', 'hooks', hook);
        writeText(path, '#!/bin/sh\necho ran >> "$(git rev-parse --git-dir)/hook-ran"\n');
        makeExecutable(path);
      }
      const workspace = gitWorkspace(repo);
      await workspace.prepareBranch(FIRST);
      repo.writeFile(APP, FIXED);

      await workspace.commitFix(FIRST, 'fix: java:S1118 (AX-1)');
      await workspace.publish(FIRST);

      const shown = await repo.git(['log', '-1', '--format=%an|%B', 'nightshift/AX-1']);
      expect(shown.trim()).toBe(
        'Night Shift Test|fix: java:S1118 (AX-1)\n\nNightshift-Attempt: AX-1/1',
      );
      expect(fileExists(join(repo.workDir, '.git', 'hook-ran'))).toBe(false);
    });

    it('refuses files that changed after they were checked', async () => {
      const repo = await aRepo();
      const workspace = gitWorkspace(repo);
      await workspace.prepareBranch(FIRST);
      repo.writeFile(APP, FIXED);
      await workspace.diffStats(FIRST);
      repo.writeFile('late.txt', 'x\n');

      expect(await rejectionOf(workspace.commitFix(FIRST, 'fix: it'))).toMatchObject({
        code: 'TREE_CHANGED',
      });
      expect(await repo.commitCount('main..nightshift/AX-1')).toBe(0);
    });
  });

  describe('publishedBranches', () => {
    it('lists only crew branches of the remote, and changes nothing in the clone', async () => {
      const repo = await aRepo();
      const names = ['nightshift/AX-1', 'nightshift-old', 'x/refs/heads/nightshift/AX-9'];
      const refs = names.map((name) => `main:refs/heads/${name}`);
      await repo.git(['push', '--quiet', 'origin', ...refs]);
      await repo.git(['branch', 'nightshift/AX-2']);
      repo.writeFile(APP, 'my own work\n');
      const state = (): Promise<string[]> =>
        Promise.all([repo.git(['for-each-ref']), repo.git(['status', '--porcelain'])]);
      const before = await state();

      expect(await gitWorkspace(repo).publishedBranches()).toEqual(['nightshift/AX-1']);

      expect(await state()).toEqual(before);
    });

    it.each([
      ['GIT_REMOTE_FAILED', 'fatal: unable to access: Could not resolve host: github.com'],
      ['GIT_AUTH', 'fatal: Authentication failed'],
    ])('reports %s instead of an empty list', async (code, stderr) => {
      const runner = new ScriptedRunner({ exitCode: 128, stderr });
      const workspace = new GitCliWorkspace(runner, { repoPath: '/repo', defaultBranch: 'main' });

      expect(await rejectionOf(workspace.publishedBranches())).toMatchObject({ code });
    });
  });

  it('refuses to work on a branch or an attempt it did not prepare', async () => {
    const workspace = new GitCliWorkspace(new ScriptedRunner(), {
      repoPath: '/repo',
      defaultBranch: 'main',
    });

    for (const call of [
      workspace.diffStats(FIRST),
      workspace.commitFix(FIRST, 'fix: it'),
      workspace.reset(FIRST),
      workspace.publish(FIRST),
    ]) {
      expect(await rejectionOf(call)).toMatchObject({ code: 'BRANCH_NOT_PREPARED' });
    }
    expect(await workspace.attemptCommit(FIRST)).toBeUndefined();
  });

  describe('publish', () => {
    async function published(): Promise<{
      repo: TempGitRepo;
      commit: string;
      fixed: FixTask;
    }> {
      const repo = await aRepo();
      const workspace = gitWorkspace(repo);
      await workspace.prepareBranch(FIRST);
      repo.writeFile(APP, FIXED);
      const commit = await workspace.commitFix(FIRST, 'fix: it');
      await workspace.publish(FIRST);
      const event = { type: 'fix_committed', changedFiles: [APP], commitSha: commit } as const;
      return { repo, commit, fixed: FIRST.transition(event, NOW) };
    }

    async function secondAttempt(repo: TempGitRepo, task: FixTaskState): Promise<GitCliWorkspace> {
      const workspace = gitWorkspace(repo);
      await workspace.prepareBranch(task);
      repo.writeFile(APP, 'class App {\n  short count;\n}\n');
      await workspace.commitFix(task, 'fix: again');
      return workspace;
    }

    function retried(fixed: FixTask): FixTask {
      return drive(fixed, ['tests_failed', 'retry', 'start_fix']);
    }

    it('replaces the last attempt after a restart, as the ledger recorded its commit', async () => {
      const { repo, fixed } = await published();
      const task = retried(fixed);
      const workspace = await secondAttempt(repo, task);

      const { sha: pushed } = await workspace.publish(task);

      expect(await repo.originSha('nightshift/AX-1')).toBe(pushed);
    });

    it('never overwrites a commit someone else put on the branch, trailer or not', async () => {
      const { repo, fixed } = await published();
      repo.writeFile('review.txt', 'my correction\n');
      const theirs = await commitAs(repo, 'fix: by a person', trailerOf(FIRST));
      await repo.git(['push', '--quiet', 'origin', 'nightshift/AX-1']);
      const task = retried(fixed);
      const workspace = await secondAttempt(repo, task);

      expect(await rejectionOf(workspace.publish(task))).toMatchObject({
        code: 'REMOTE_BRANCH_MOVED',
      });
      expect(await repo.originSha('nightshift/AX-1')).toBe(theirs);
    });

    it('pushes the commit it remembers, not what the branch points at', async () => {
      const repo = await aRepo();
      const workspace = gitWorkspace(repo);
      await workspace.prepareBranch(FIRST);
      repo.writeFile(APP, FIXED);
      const commit = await workspace.commitFix(FIRST, 'fix: it');
      repo.writeFile('extra.txt', 'x\n');
      await commitAs(repo, 'feat: added by the tests');

      await workspace.publish(FIRST);

      expect(await repo.originSha('nightshift/AX-1')).toBe(commit);
    });

    it('refuses when the attempt made no commit', async () => {
      const repo = await aRepo();
      const workspace = gitWorkspace(repo);
      await workspace.prepareBranch(FIRST);

      expect(await rejectionOf(workspace.publish(FIRST))).toMatchObject({
        code: 'NOTHING_TO_PUBLISH',
      });
      expect(await repo.originBranches()).toEqual(['main']);
    });
  });
});
