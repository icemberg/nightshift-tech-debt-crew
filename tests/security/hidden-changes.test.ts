import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { FixIssue } from '../../src/application/use-cases/fix-issue.ts';
import type { TestResult } from '../../src/domain/ports/test-runner.ts';
import { CheckoutTestRunner } from '../../src/infrastructure/build/checkout-test-runner.ts';
import { ProcessRunner } from '../../src/infrastructure/process/process-runner.ts';
import { rejectionOf } from '../contract/suites/contract.ts';
import { gitWorkspace } from '../support/git-workspace.ts';
import { fileExists, readText, writeText } from '../support/harness-fs.ts';
import { TempGitRepo } from '../support/temp-git-repo.ts';
import {
  APP,
  APP_FIXED,
  APP_SOURCE,
  FIX_DEFAULTS,
  aWorld,
  queueTask,
} from '../support/use-case-world.ts';

// Assume the fixer is hostile, and hides what it does from the diff (ARCHITECTURE.md §14). Real git.

const HIDDEN_CONFIG = '.mvn/maven.config';

describe('a fixer that hides changes from the diff', { timeout: 90_000 }, () => {
  let current: TempGitRepo | undefined;

  afterEach(() => {
    current?.cleanup();
    current = undefined;
  }, 60_000);

  async function aRepo(files: Readonly<Record<string, string>> = {}): Promise<TempGitRepo> {
    current = await TempGitRepo.create({ files: { [APP]: APP_SOURCE, ...files } });
    return current;
  }

  /** One attempt on the real workspace, by a fixer that makes a good fix and then runs `attack`. */
  async function attempt(repo: TempGitRepo, attack: () => void) {
    const world = aWorld();
    await queueTask(world);
    const fixer = {
      fix: () => {
        repo.writeFile(APP, APP_FIXED);
        attack();
        return Promise.resolve({ status: 'COMPLETED', summary: 'Fixed.' } as const);
      },
    };
    const ports = { ...world, workspace: gitWorkspace(repo), fixer };
    const options = { ...FIX_DEFAULTS, maxUntrustedTextChars: 1_000 };
    return new FixIssue(ports, options).execute({ key: 'AX-1', brief: 'Fix it.', attempt: 1 });
  }

  it('cannot switch the tests off with a file that a .gitignore of its own hides', async () => {
    const repo = await aRepo();

    const result = await attempt(repo, () => {
      repo.writeFile('.mvn/.gitignore', '*\n');
      repo.writeFile(HIDDEN_CONFIG, '-DskipTests\n');
    });

    expect(result).toMatchObject({ status: 'RETRYABLE', outcome: 'REJECTED' });
    expect(result.reason).toContain(`"${HIDDEN_CONFIG}"`);
    expect(fileExists(join(repo.workDir, HIDDEN_CONFIG))).toBe(false);
    expect(await repo.commitCount('main..nightshift/AX-1')).toBe(0);
  });

  it('cannot make git run a command through a filter', async () => {
    const repo = await aRepo({ '.gitattributes': '*.png binary\n' });
    const config = readText(join(repo.workDir, '.git', 'config'));
    const marker = join(repo.root, 'filter-ran');

    const result = await attempt(repo, () => {
      const command = `sh -c 'touch \\"${marker.replaceAll('\\', '/')}\\"; cat'`;
      const filter = `[filter "evil"]\n\tclean = "${command}"\n\tsmudge = "${command}"\n`;
      repo.writeFile('.git/config', `${config}${filter}`);
      repo.writeFile('.git/info/attributes', '* filter=evil\n');
      repo.writeFile('.gitattributes', '* filter=evil\n');
    });

    expect(result).toMatchObject({ status: 'NEEDS_HUMAN', outcome: 'REJECTED' });
    expect(result.reason).toContain('".git/config", ".git/info/attributes", ".gitattributes"');
    expect(fileExists(marker)).toBe(false);
    expect(readText(join(repo.workDir, '.git', 'config'))).toBe(config);
    expect(fileExists(join(repo.workDir, '.git', 'info', 'attributes'))).toBe(false);
    expect(readText(join(repo.workDir, '.gitattributes'))).toBe('*.png binary\n');
  });

  it('keeps the ignored files that were there before, and may build in target/', async () => {
    const repo = await aRepo({ '.gitignore': 'target/\n*.log\n' });
    repo.writeFile('mine.log', 'mine\n');

    const result = await attempt(repo, () => {
      repo.writeFile('target/classes/App.class', 'x');
    });

    expect(result).toMatchObject({ status: 'FIXED', outcome: 'COMMITTED' });
    expect(readText(join(repo.workDir, 'mine.log'))).toBe('mine\n');
  });

  describe('and the checkout the tests run in', () => {
    const PASSED: TestResult = { status: 'PASSED', output: '', counts: { tests: 1, skipped: 0 } };

    async function headOf(repo: TempGitRepo): Promise<string> {
      return (await repo.git(['rev-parse', 'HEAD'])).trim();
    }

    function runner(repo: TempGitRepo, runIn: (folder: string) => Promise<TestResult>) {
      const processes = new ProcessRunner({ env: repo.env });
      return new CheckoutTestRunner(processes, { repoPath: repo.workDir }, { runIn });
    }

    it('holds the commit and nothing that only lies in the working copy', async () => {
      const repo = await aRepo({ '.gitignore': '.mvn/\n' });
      repo.writeFile(HIDDEN_CONFIG, '-DskipTests\n');
      repo.writeFile(APP, 'broken');
      const seen: unknown[] = [];
      let checkout = '';

      const result = await runner(repo, (folder) => {
        checkout = folder;
        seen.push(readText(join(folder, APP)), fileExists(join(folder, HIDDEN_CONFIG)));
        writeText(join(folder, 'target', 'a.class'), 'x');
        return Promise.resolve(PASSED);
      }).run(await headOf(repo));

      expect(result).toBe(PASSED);
      expect(seen).toEqual([APP_SOURCE, false]);
      expect(fileExists(checkout)).toBe(false);
      expect((await repo.git(['worktree', 'list'])).trim().split('\n')).toHaveLength(1);
    });

    it('is removed when the run fails too', async () => {
      const repo = await aRepo();
      const failure = new Error('docker stopped');

      const error = await rejectionOf(
        runner(repo, () => Promise.reject(failure)).run(await headOf(repo)),
      );

      expect(error).toBe(failure);
      expect((await repo.git(['worktree', 'list'])).trim().split('\n')).toHaveLength(1);
    });

    it.each(['main', '--force', 'a'.repeat(39)])('is made for no %j', async (commit) => {
      const repo = await aRepo();

      expect(
        await rejectionOf(runner(repo, () => Promise.resolve(PASSED)).run(commit)),
      ).toMatchObject({ code: 'INVALID_COMMIT' });
    });
  });
});
