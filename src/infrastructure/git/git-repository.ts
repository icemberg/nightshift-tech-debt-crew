import { isFullCommitId } from '../../domain/policies/commit-id.ts';
import type { DiffStats } from '../../domain/policies/fix-limits.ts';
import type { GitCli } from './git-cli.ts';
import { parseTreeDiff } from './tree-diff.ts';

export const REMOTE = 'origin';
const HEADS = 'refs/heads/';
const DIFF_OPTIONS = ['-r', '--find-renames', '--no-ext-diff', '--no-textconv', '--no-color'];
// Maven's build output: ignored, large, and rebuilt by every test run in a checkout of its own.
const NOT_BUILD_OUTPUT = ':(exclude,glob)**/target/**';
// One command line must stay short enough for Windows.
const PATHS_PER_CALL = 100;

export interface CommitFacts {
  readonly parents: readonly string[];
  /** The value of each trailer with the asked-for key. */
  readonly trailers: readonly string[];
}

export interface NewCommit {
  readonly tree: string;
  readonly parent: string;
  /** Each part becomes a paragraph. */
  readonly message: readonly string[];
}

interface RemoteRef {
  readonly commit: string;
  /** The full name, e.g. `refs/heads/main`. */
  readonly ref: string;
}

/**
 * The git steps GitCliWorkspace is made of. They use git's plumbing commands, which ignore the
 * user's display settings and act on exact commits and trees instead of on whatever HEAD points at.
 */
export class GitRepository {
  readonly #git: GitCli;

  public constructor(git: GitCli) {
    this.#git = git;
  }

  /** The checked-out branch, or undefined when HEAD is detached. */
  public async currentBranch(): Promise<string | undefined> {
    return (await this.#git.query(['symbolic-ref', '--quiet', '--short', 'HEAD']))?.trim();
  }

  public async hasUncommittedWork(): Promise<boolean> {
    const status = ['status', '--porcelain', '-z', '--untracked-files=all'];
    return (await this.#git.local(status)) !== '';
  }

  /** Every untracked file git ignores, one by one, apart from build output under `target/`. */
  public async ignoredFiles(): Promise<readonly string[]> {
    const list = ['ls-files', '-z', '--others', '--ignored', '--exclude-standard'];
    const output = await this.#git.local([...list, '--', '.', NOT_BUILD_OUTPUT]);
    return output.split('\0').filter((path) => path !== '');
  }

  /** Deletes these files, each only while git still ignores it. */
  public async removeIgnored(paths: readonly string[]): Promise<void> {
    for (let start = 0; start < paths.length; start += PATHS_PER_CALL) {
      const batch = paths.slice(start, start + PATHS_PER_CALL).map((path) => `:(literal)${path}`);
      await this.#git.local(['clean', '--quiet', '--force', '-X', '--', ...batch]);
    }
  }

  /** The text of each path in a commit or tree; a path that is not a file there is left out. */
  public async readFiles(
    treeish: string,
    paths: readonly string[],
  ): Promise<ReadonlyMap<string, string>> {
    const texts = new Map<string, string>();
    for (let start = 0; start < paths.length; start += PATHS_PER_CALL) {
      const batch = paths.slice(start, start + PATHS_PER_CALL);
      const listing = await this.#git.local(['ls-tree', '-z', treeish, '--', ...batch]);
      for (const [path, blob] of blobsIn(listing)) {
        texts.set(path, await this.#git.local(['cat-file', 'blob', blob]));
      }
    }
    return texts;
  }

  /** Fetches the branch into its remote-tracking branch and returns its commit. */
  public async fetch(branch: string): Promise<string> {
    const tracking = `refs/remotes/${REMOTE}/${branch}`;
    const refspec = `+refs/heads/${branch}:${tracking}`;
    const quiet = ['--quiet', '--no-tags', '--no-recurse-submodules'];
    await this.#git.remote(['fetch', ...quiet, REMOTE, refspec]);
    return (await this.#git.local(['rev-parse', '--verify', `${tracking}^{commit}`])).trim();
  }

  /** The commit a local branch points at, or undefined when there is no such branch. */
  public async tipOf(branch: string): Promise<string | undefined> {
    const name = `refs/heads/${branch}^{commit}`;
    return (await this.#git.query(['rev-parse', '--verify', '--quiet', name]))?.trim();
  }

  public async hasCommit(sha: string): Promise<boolean> {
    const name = `${sha}^{commit}`;
    return (
      isFullCommitId(sha) &&
      (await this.#git.query(['rev-parse', '--verify', '--quiet', name])) !== undefined
    );
  }

  public async treeOf(commit: string): Promise<string> {
    return (await this.#git.local(['rev-parse', '--verify', `${commit}^{tree}`])).trim();
  }

  public async factsOf(commit: string, trailerKey: string): Promise<CommitFacts> {
    const format = `--format=%P%x00%(trailers:key=${trailerKey},valueonly)`;
    const output = await this.#git.local(['log', '-1', '--no-show-signature', format, commit]);
    const [parents = '', trailers = ''] = output.split('\0');
    return {
      parents: parents.split(' ').filter((parent) => parent !== ''),
      trailers: trailers.split('\n').filter((value) => value !== ''),
    };
  }

  public async isAncestor(commit: string, descendant: string): Promise<boolean> {
    return (
      (await this.#git.query(['merge-base', '--is-ancestor', commit, descendant])) !== undefined
    );
  }

  /**
   * Checks the branch out at `commit`, whatever state the fixer left the repository in: changes and
   * untracked files are discarded, ignored files are kept.
   */
  public async restore(branch: string, commit: string): Promise<void> {
    await this.#pointAt(branch, commit);
    // Finds the files that already match, so the reset rewrites only the others.
    await this.#git.query(['update-index', '-q', '--refresh']);
    await this.#git.local(['reset', '--quiet', '--hard']);
    // The second `f` also removes folders that are git repositories of their own.
    await this.#git.local(['clean', '--quiet', '-ffd']);
  }

  /** Stages every difference between `commit` and the working tree; returns the staged tree. */
  public async stageAll(branch: string, commit: string): Promise<string> {
    await this.#pointAt(branch, commit);
    await this.#git.local(['add', '--all']);
    return (await this.#git.local(['write-tree'])).trim();
  }

  /** Commits a staged tree on the branch, which must still point at the parent. */
  public async commit(branch: string, commit: NewCommit): Promise<string> {
    const message = commit.message.flatMap((part) => ['-m', part]);
    const args = ['commit-tree', commit.tree, '-p', commit.parent, ...message];
    const sha = (await this.#git.local(args)).trim();
    const move = ['update-ref', '--no-deref', `refs/heads/${branch}`, sha, commit.parent];
    await this.#git.local(move);
    return sha;
  }

  /** What changed between two commits or trees. */
  public async diff(from: string, to: string): Promise<DiffStats> {
    const trees = [from, to];
    const summaryOptions = ['--raw', '--numstat', '-z'];
    const summary = await this.#git.local([
      'diff-tree',
      ...DIFF_OPTIONS,
      ...summaryOptions,
      ...trees,
    ]);
    const patchOptions = ['--patch', '--unified=0'];
    const patch = await this.#git.local(['diff-tree', ...DIFF_OPTIONS, ...patchOptions, ...trees]);
    return parseTreeDiff(summary, patch);
  }

  /** The commit the branch has on the remote now, or undefined when the remote has no such branch. */
  public async remoteTip(branch: string): Promise<string | undefined> {
    const name = `${HEADS}${branch}`;
    return (await this.#remoteRefs(name)).find(({ ref }) => ref === name)?.commit;
  }

  /** The branches the remote has now whose names start with `prefix`. */
  public async remoteBranches(prefix: string): Promise<readonly string[]> {
    const start = `${HEADS}${prefix}`;
    const refs = await this.#remoteRefs(`${start}*`);
    // ls-remote also matches the pattern against the end of longer ref names.
    return refs
      .filter(({ ref }) => ref.startsWith(start))
      .map(({ ref }) => ref.slice(HEADS.length));
  }

  /** Pushes one exact commit, and only while the remote branch is still at `lease`. */
  public async push(branch: string, sha: string, lease: string | undefined): Promise<void> {
    const name = `refs/heads/${branch}`;
    const options = ['--porcelain', '--no-verify', '--no-follow-tags', '--recurse-submodules=no'];
    const withLease = `--force-with-lease=${name}:${lease ?? ''}`;
    await this.#git.remote(['push', ...options, withLease, REMOTE, `${sha}:${name}`]);
  }

  async #remoteRefs(pattern: string): Promise<readonly RemoteRef[]> {
    const output = await this.#git.remote(['ls-remote', REMOTE, pattern]);
    return output.split('\n').map((line) => {
      const [commit = '', ref = ''] = line.split('\t');
      return { commit, ref };
    });
  }

  /**
   * Points HEAD, the branch and a brand-new index at `commit`, leaving the files alone. The new index
   * has none of the flags (assume-unchanged, skip-worktree) that would hide a change from git.
   */
  async #pointAt(branch: string, commit: string): Promise<void> {
    const name = `refs/heads/${branch}`;
    await this.#git.local(['update-ref', '--no-deref', name, commit]);
    await this.#git.local(['symbolic-ref', 'HEAD', name]);
    await this.#git.local(['read-tree', commit]);
  }
}

/** The regular files of `ls-tree -z` output, as [path, blob id]. */
function blobsIn(listing: string): (readonly [string, string])[] {
  return listing
    .split('\0')
    .filter((entry) => entry !== '')
    .flatMap((entry) => {
      // The path may itself hold a tab: only the first one ends the info.
      const tab = entry.indexOf('\t');
      const path = entry.slice(tab + 1);
      const [mode, type, blob = ''] = entry.slice(0, Math.max(tab, 0)).split(' ');
      return type === 'blob' && mode !== '120000' ? [[path, blob] as const] : [];
    });
}
