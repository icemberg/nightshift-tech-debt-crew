import { PermanentError } from '../../domain/errors.ts';
import type { FixTaskState } from '../../domain/model/fix-task.ts';
import { assertPublishable, BRANCH_PREFIX } from '../../domain/policies/branch-policy.ts';
import type { DiffStats } from '../../domain/policies/fix-limits.ts';
import { testFilePaths } from '../../domain/policies/test-weakening.ts';
import type {
  AttemptCommit,
  HiddenChanges,
  PublishResult,
  RecordedFix,
  Workspace,
} from '../../domain/ports/workspace.ts';
import type { CommandRunner } from '../process/process-runner.ts';
import { GitCli } from './git-cli.ts';
import { GitRepository } from './git-repository.ts';
import type { GitSettingsNote } from './git-settings-note.ts';
import { readGitSettings, restoreGitSettings, type GitSettings } from './git-settings.ts';

const ATTEMPT_TRAILER = 'Nightshift-Attempt';

export interface GitCliWorkspaceOptions {
  readonly repoPath: string;
  readonly defaultBranch: string;
  /** Keeps git's settings for the case that the crew crashes while the fixer works. */
  readonly settingsNote?: GitSettingsNote | undefined;
}

/** What the branch must hold. Kept in memory, where the fixer cannot change it. */
interface PreparedBranch {
  readonly branch: string;
  readonly attempt: string;
  /** The tip of the default branch on the remote when the branch was prepared. */
  readonly base: string;
  /** The attempt's commit, once there is one. */
  readonly commit: string | undefined;
  /** The tree the last diffStats described: the only one commitFix may commit after it. */
  readonly checkedTree: string | undefined;
}

/** What watchHiddenChanges noted for an attempt. */
interface Watched {
  readonly attempt: string;
  readonly settings: GitSettings;
  readonly ignored: ReadonlySet<string>;
}

/**
 * The target repository through the git command line. It trusts nothing the fixer could have changed
 * in the repository: before it reads or commits anything, it points HEAD, the branch and the index
 * back at the commit it remembers.
 */
export class GitCliWorkspace implements Workspace {
  readonly #repository: GitRepository;
  readonly #repoPath: string;
  readonly #defaultBranch: string;
  readonly #settingsNote: GitSettingsNote | undefined;
  readonly #ownCommits = new Set<string>();
  #prepared: PreparedBranch | undefined;
  #watched: Watched | undefined;

  public constructor(runner: CommandRunner, options: GitCliWorkspaceOptions) {
    this.#repository = new GitRepository(new GitCli({ runner, repoPath: options.repoPath }));
    this.#repoPath = options.repoPath;
    this.#defaultBranch = options.defaultBranch;
    this.#settingsNote = options.settingsNote;
  }

  public async prepareBranch(task: FixTaskState): Promise<void> {
    const { branch } = task;
    assertPublishable(branch, this.#defaultBranch);
    if (this.#prepared === undefined) {
      await this.#refuseUncommittedWork();
    }
    const base = await this.#repository.fetch(this.#defaultBranch);
    const tip = await this.#repository.tipOf(branch);
    const isOwn = tip !== undefined && (await this.#isAttemptCommit(tip, task, base));
    const commit = isOwn ? tip : undefined;
    await this.#repository.restore(branch, commit ?? base);
    const attempt = attemptId(task);
    this.#prepared = { branch, attempt, base, commit, checkedTree: undefined };
  }

  public async watchHiddenChanges(task: FixTaskState): Promise<void> {
    const { attempt } = this.#preparedFor(task);
    const settings = await readGitSettings(this.#repoPath);
    const ignored = new Set(await this.#repository.ignoredFiles());
    await this.#settingsNote?.save(settings);
    this.#watched = { attempt, settings, ignored };
  }

  /** Settings first: the git commands that list and remove ignored files must not read the fixer's. */
  public async undoHiddenChanges(task: FixTaskState): Promise<HiddenChanges> {
    const { attempt } = this.#preparedFor(task);
    const watched = this.#watched;
    if (watched?.attempt !== attempt) {
      const detail = `Nothing was watched for attempt ${attempt}; call watchHiddenChanges first`;
      throw new PermanentError('NOT_WATCHED', detail);
    }
    const gitSettings = await restoreGitSettings(this.#repoPath, watched.settings);
    await this.#settingsNote?.clear();
    const now = await this.#repository.ignoredFiles();
    const ignoredFiles = now.filter((path) => !watched.ignored.has(path));
    await this.#repository.removeIgnored(ignoredFiles);
    this.#watched = undefined;
    return Object.freeze({
      gitSettings: Object.freeze([...gitSettings]),
      ignoredFiles: Object.freeze(ignoredFiles),
    });
  }

  public async diffStats(task: FixTaskState): Promise<DiffStats> {
    const prepared = this.#preparedFor(task);
    const expected = expectedCommit(prepared);
    const checkedTree = await this.#repository.stageAll(prepared.branch, expected);
    const diff = await this.#repository.diff(expected, checkedTree);
    this.#prepared = { ...prepared, checkedTree };
    return diff;
  }

  public async readFiles(
    task: FixTaskState,
    paths: readonly string[],
  ): Promise<ReadonlyMap<string, string>> {
    const { checkedTree, commit, branch } = this.#preparedFor(task);
    const tree = checkedTree ?? commit;
    if (tree === undefined) {
      const detail = `Nothing on ${branch} was checked yet; call diffStats first`;
      throw new PermanentError('NOTHING_CHECKED', detail);
    }
    return this.#repository.readFiles(tree, paths);
  }

  public async commitFix(task: FixTaskState, message: string): Promise<string> {
    const prepared = this.#preparedFor(task);
    if (prepared.commit !== undefined) {
      return prepared.commit;
    }
    const { branch, base, checkedTree } = prepared;
    const tree = await this.#repository.stageAll(branch, base);
    if (checkedTree !== undefined && tree !== checkedTree) {
      throw new PermanentError(
        'TREE_CHANGED',
        `Files on ${branch} changed after they were checked`,
      );
    }
    if (tree === (await this.#repository.treeOf(base))) {
      throw new PermanentError('NOTHING_TO_COMMIT', `Nothing to commit on ${branch}`);
    }
    const trailer = `${ATTEMPT_TRAILER}: ${prepared.attempt}`;
    const newCommit = { tree, parent: base, message: [message, trailer] };
    const commit = await this.#repository.commit(branch, newCommit);
    this.#ownCommits.add(commit);
    this.#prepared = { ...prepared, commit, checkedTree: undefined };
    return commit;
  }

  public async attemptCommit(task: FixTaskState): Promise<AttemptCommit | undefined> {
    const prepared = this.#prepared;
    if (prepared?.commit === undefined || !isPreparedFor(prepared, task)) {
      return undefined;
    }
    const { commit } = prepared;
    const { parents } = await this.#repository.factsOf(commit, ATTEMPT_TRAILER);
    const parent = parents[0] ?? prepared.base;
    const diff = await this.#repository.diff(parent, commit);
    return Object.freeze({ sha: commit, parent, diff });
  }

  public async recordedFix(sha: string): Promise<RecordedFix | undefined> {
    if (!(await this.#repository.hasCommit(sha))) {
      return undefined;
    }
    const { parents } = await this.#repository.factsOf(sha, ATTEMPT_TRAILER);
    const [parent] = parents;
    if (parent === undefined) {
      return undefined;
    }
    const diff = await this.#repository.diff(parent, sha);
    const testFileTexts = await this.#repository.readFiles(sha, testFilePaths(diff));
    return Object.freeze({ diff, testFileTexts });
  }

  public async reset(task: FixTaskState): Promise<void> {
    const prepared = this.#preparedFor(task);
    await this.#repository.restore(prepared.branch, expectedCommit(prepared));
    this.#prepared = { ...prepared, checkedTree: undefined };
  }

  public async publish(task: FixTaskState): Promise<PublishResult> {
    assertPublishable(task.branch, this.#defaultBranch);
    const { branch, commit: sha } = this.#preparedFor(task);
    if (sha === undefined) {
      throw new PermanentError('NOTHING_TO_PUBLISH', `The attempt made no commit on ${branch}`);
    }
    const remoteTip = await this.#repository.remoteTip(branch);
    if (remoteTip === sha) {
      return Object.freeze({ sha, pushed: false });
    }
    if (remoteTip !== undefined && !this.#isOwnCommit(remoteTip, task)) {
      const detail = `${branch} on the remote holds a commit the crew did not make`;
      throw new PermanentError('REMOTE_BRANCH_MOVED', detail, { context: { branch, remoteTip } });
    }
    await this.#repository.push(branch, sha, remoteTip);
    return Object.freeze({ sha, pushed: true });
  }

  public publishedBranches(): Promise<readonly string[]> {
    return this.#repository.remoteBranches(BRANCH_PREFIX);
  }

  /** Protects the user's own work in the clone; a crew branch holds only the crew's leftovers. */
  async #refuseUncommittedWork(): Promise<void> {
    const current = await this.#repository.currentBranch();
    if (current?.startsWith(BRANCH_PREFIX) === true) {
      return;
    }
    if (await this.#repository.hasUncommittedWork()) {
      const where = current ?? 'a detached HEAD';
      const detail = `The target repository has uncommitted or untracked files on ${where}; commit, stash or remove them first`;
      throw new PermanentError('WORKTREE_DIRTY', detail);
    }
  }

  /** True for a commit with exactly this attempt's trailer, made on top of the default branch. */
  async #isAttemptCommit(sha: string, task: FixTaskState, base: string): Promise<boolean> {
    const { parents, trailers } = await this.#repository.factsOf(sha, ATTEMPT_TRAILER);
    const [parent] = parents;
    return (
      parent !== undefined &&
      parents.length === 1 &&
      trailers.length === 1 &&
      trailers[0] === attemptId(task) &&
      (await this.#repository.isAncestor(parent, base))
    );
  }

  /** Only commits the ledger recorded or this process made; a trailer could be anyone's. */
  #isOwnCommit(sha: string, task: FixTaskState): boolean {
    return this.#ownCommits.has(sha) || task.attempts.some((attempt) => attempt.commitSha === sha);
  }

  #preparedFor(task: FixTaskState): PreparedBranch {
    if (this.#prepared === undefined || !isPreparedFor(this.#prepared, task)) {
      const detail = `${JSON.stringify(task.branch)} is not prepared for attempt ${attemptId(task)}; call prepareBranch first`;
      throw new PermanentError('BRANCH_NOT_PREPARED', detail);
    }
    return this.#prepared;
  }
}

function isPreparedFor(prepared: PreparedBranch, task: FixTaskState): boolean {
  return prepared.branch === task.branch && prepared.attempt === attemptId(task);
}

function expectedCommit(prepared: PreparedBranch): string {
  return prepared.commit ?? prepared.base;
}

function attemptId(task: FixTaskState): string {
  return `${task.issue.key}/${String(task.attempts.length)}`;
}
