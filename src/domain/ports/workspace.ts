import type { FixTaskState } from '../model/fix-task.ts';
import type { DiffStats } from '../policies/fix-limits.ts';

export interface PublishResult {
  /** The commit the remote branch now points at. */
  readonly sha: string;
  /** False when the remote already had this commit, so nothing was pushed. */
  readonly pushed: boolean;
}

/** A commit an attempt made, found again by its trailer. */
export interface AttemptCommit {
  readonly sha: string;
  /** The commit it was made on: the tip of the default branch when the attempt began. */
  readonly parent: string;
  /** What the commit changed. The fixer can forge a trailer, so the caller checks this diff too. */
  readonly diff: DiffStats;
}

/** What a commit changed, read from the commit itself. */
export interface RecordedFix {
  readonly diff: DiffStats;
  /** The text of each changed test file that the commit still holds, by its path. */
  readonly testFileTexts: ReadonlyMap<string, string>;
}

/** What the fixer changed that a diff of the tracked files does not show. */
export interface HiddenChanges {
  /** Git's own settings (`.git/config`, `.git/info/*`) and `.gitattributes` files that changed. */
  readonly gitSettings: readonly string[];
  /** New files git ignores, apart from build output under `target/`. */
  readonly ignoredFiles: readonly string[];
}

/**
 * The target repository's working tree and its remote (adapter: GitCliWorkspace). The caller never
 * sees git commands, branch-exists checks or retries.
 *
 * - Errors: TransientError on a timeout or a network failure; PermanentError when git
 *   is missing, the repository is broken, or there is nothing to commit; ProtectedBranchError when
 *   `publish` is asked to push anything but `nightshift/<issue key>`.
 * - Idempotent: every method. A commit carries the trailer `Nightshift-Attempt: <key>/<n>`, so a
 *   replayed step finds the commit it already made instead of making another.
 * - Timeout: every git call has the adapter's timeout.
 */
export interface Workspace {
  /**
   * Checks out `task.branch` with a clean tree: created from the default branch when missing, else
   * reset to it. A branch whose tip is already the current attempt's commit is kept as it is.
   */
  prepareBranch(task: FixTaskState): Promise<void>;
  /** Notes git's settings and the ignored files, before the fixer runs on the prepared branch. */
  watchHiddenChanges(task: FixTaskState): Promise<void>;
  /**
   * After the fixer: restores the git settings noted by watchHiddenChanges and removes the new ignored
   * files, before anything else runs git, and says what it found.
   */
  undoHiddenChanges(task: FixTaskState): Promise<HiddenChanges>;
  /** The uncommitted changes on `task.branch`, untracked files included. */
  diffStats(task: FixTaskState): Promise<DiffStats>;
  /**
   * The text of each path as diffStats last checked it, or else as the attempt's commit holds it. A path
   * that is not there is left out.
   */
  readFiles(task: FixTaskState, paths: readonly string[]): Promise<ReadonlyMap<string, string>>;
  /** Commits every change for the current attempt and returns its SHA; a repeat returns the same. */
  commitFix(task: FixTaskState, message: string): Promise<string>;
  /**
   * The current attempt's commit when it is the tip of `task.branch`, found by its trailer, else
   * undefined. Read only: a step replayed after a crash uses it to find the commit it already made.
   */
  attemptCommit(task: FixTaskState): Promise<AttemptCommit | undefined>;
  /**
   * What a commit of the ledger changed, or undefined when the clone does not hold it. Read only: needs no
   * prepared branch.
   */
  recordedFix(sha: string): Promise<RecordedFix | undefined>;
  /** Discards every uncommitted change on `task.branch`. */
  reset(task: FixTaskState): Promise<void>;
  /** Pushes `task.branch` (with a lease, as a retry replaces the last attempt); a no-op when done. */
  publish(task: FixTaskState): Promise<PublishResult>;
  /** Every `nightshift/` branch on the remote now, from any night. Read only: needs no prepared branch. */
  publishedBranches(): Promise<readonly string[]>;
}
