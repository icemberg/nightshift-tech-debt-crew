import type { FixTaskState } from '../../src/domain/model/fix-task.ts';
import { GitCli } from '../../src/infrastructure/git/git-cli.ts';
import { GitCliWorkspace } from '../../src/infrastructure/git/git-cli-workspace.ts';
import { GitRepository } from '../../src/infrastructure/git/git-repository.ts';
import { ProcessRunner } from '../../src/infrastructure/process/process-runner.ts';
import type { TempGitRepo } from './temp-git-repo.ts';

/** The real adapter on a temp repository. A second one on the same repo is a restarted process. */
export function gitWorkspace(repo: TempGitRepo): GitCliWorkspace {
  const runner = new ProcessRunner({ env: repo.env });
  return new GitCliWorkspace(runner, {
    repoPath: repo.workDir,
    defaultBranch: repo.defaultBranch,
  });
}

export function gitRepository(repo: TempGitRepo): GitRepository {
  const runner = new ProcessRunner({ env: repo.env });
  return new GitRepository(new GitCli({ runner, repoPath: repo.workDir }));
}

export interface TreeEntry {
  readonly path: string;
  readonly mode?: '100644' | '100755' | '120000' | '160000';
  readonly content?: string;
}

/**
 * Builds a git tree straight in the object store, so a test can use names and file types the disk
 * of this OS cannot hold. A submodule entry points at a commit that need not exist.
 */
export async function writeTree(repo: TempGitRepo, entries: readonly TreeEntry[]): Promise<string> {
  await repo.git(['read-tree', '--empty']);
  for (const { path, mode = '100644', content = '' } of entries) {
    const id = mode === '160000' ? content : await writeBlob(repo, content);
    // Git for Windows refuses names NTFS cannot hold, even though nothing is written to disk here.
    const anyName = ['-c', 'core.protectNTFS=false'];
    await repo.git([...anyName, 'update-index', '--add', '--cacheinfo', mode, id, path]);
  }
  return (await repo.git(['write-tree'])).trim();
}

async function writeBlob(repo: TempGitRepo, content: string): Promise<string> {
  repo.writeFile('.git/blob.tmp', content);
  return (await repo.git(['hash-object', '-w', '--no-filters', '.git/blob.tmp'])).trim();
}

/** The trailer an attempt's commit carries. */
export function trailerOf(task: FixTaskState): string {
  return `Nightshift-Attempt: ${task.issue.key}/${String(task.attempts.length)}`;
}
