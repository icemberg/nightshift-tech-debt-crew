import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { makeTempDir, removeTree, writeText } from './harness-fs.ts';

const execFileAsync = promisify(execFile);

const GIT_TIMEOUT_MS = 30_000;

/** Who commits in a TempGitRepo; never the git identity of the person running the tests. */
export const TEST_GIT_IDENTITY = {
  name: 'Night Shift Test',
  email: 'nightshift-test@example.invalid',
} as const;

// A fixed date makes every commit SHA the same on every run.
const COMMIT_DATE = '2026-01-01T22:00:00Z';

export interface TempGitRepoOptions {
  readonly defaultBranch?: string;
  readonly files?: Readonly<Record<string, string>>;
}

/**
 * A working repository (`work/`) plus a local bare `origin.git` it has pushed its first commit to,
 * so real git push and branch checks run without GitHub. Git runs isolated from the user's system
 * and global config, with a fixed identity and `core.autocrlf=false`.
 */
export class TempGitRepo {
  public readonly root: string;
  public readonly workDir: string;
  public readonly originDir: string;
  public readonly defaultBranch: string;
  /** The environment every git call gets; pass it to anything that runs git in this repo. */
  public readonly env: Readonly<Record<string, string>>;

  private constructor(root: string, defaultBranch: string) {
    this.root = root;
    this.workDir = join(root, 'work');
    this.originDir = join(root, 'origin.git');
    this.defaultBranch = defaultBranch;
    this.env = isolatedGitEnv(join(root, 'empty.gitconfig'));
  }

  public static async create(options: TempGitRepoOptions = {}): Promise<TempGitRepo> {
    const repo = new TempGitRepo(makeTempDir('git'), options.defaultBranch ?? 'main');
    try {
      await repo.initialise(options.files ?? { 'README.md': '# Sample\n' });
    } catch (error) {
      repo.cleanup();
      throw error;
    }
    return repo;
  }

  /** Runs git in the working repository and returns its stdout. */
  public git(args: readonly string[]): Promise<string> {
    return this.gitIn(this.workDir, args);
  }

  /** Writes a file in the working repository, relative to its root. */
  public writeFile(path: string, content: string): void {
    writeText(join(this.workDir, path), content);
  }

  /** The branch names on origin. */
  public async originBranches(): Promise<readonly string[]> {
    const output = await this.gitIn(this.originDir, [
      'for-each-ref',
      '--format=%(refname:short)',
      'refs/heads',
    ]);
    return output.split('\n').filter((line) => line !== '');
  }

  /** How many commits the branch has in the working repository. */
  public async commitCount(branch: string): Promise<number> {
    return Number((await this.git(['rev-list', '--count', branch])).trim());
  }

  public cleanup(): void {
    removeTree(this.root);
  }

  private async initialise(files: Readonly<Record<string, string>>): Promise<void> {
    writeText(join(this.root, 'empty.gitconfig'), '');
    const branch = `--initial-branch=${this.defaultBranch}`;
    await this.gitIn(this.root, ['init', '--quiet', '--bare', branch, this.originDir]);
    await this.gitIn(this.root, ['init', '--quiet', branch, this.workDir]);
    for (const [path, content] of Object.entries(files)) {
      this.writeFile(path, content);
    }
    await this.git(['add', '--all']);
    await this.git(['commit', '--quiet', '--message', 'Initial commit']);
    await this.git(['remote', 'add', 'origin', this.originDir]);
    await this.git(['push', '--quiet', 'origin', this.defaultBranch]);
  }

  private async gitIn(cwd: string, args: readonly string[]): Promise<string> {
    const { stdout } = await execFileAsync('git', [...args], {
      cwd,
      env: this.env,
      timeout: GIT_TIMEOUT_MS,
      windowsHide: true,
      encoding: 'utf8',
    });
    return stdout;
  }
}

function isolatedGitEnv(globalConfig: string): Record<string, string> {
  const inherited = Object.entries(process.env).filter(
    (entry): entry is [string, string] =>
      entry[1] !== undefined && !entry[0].toUpperCase().startsWith('GIT_'),
  );
  return {
    ...Object.fromEntries(inherited),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: globalConfig,
    GIT_AUTHOR_NAME: TEST_GIT_IDENTITY.name,
    GIT_AUTHOR_EMAIL: TEST_GIT_IDENTITY.email,
    GIT_AUTHOR_DATE: COMMIT_DATE,
    GIT_COMMITTER_NAME: TEST_GIT_IDENTITY.name,
    GIT_COMMITTER_EMAIL: TEST_GIT_IDENTITY.email,
    GIT_COMMITTER_DATE: COMMIT_DATE,
    GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_0: 'core.autocrlf',
    GIT_CONFIG_VALUE_0: 'false',
    GIT_CONFIG_KEY_1: 'commit.gpgsign',
    GIT_CONFIG_VALUE_1: 'false',
  };
}
