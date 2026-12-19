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
  /** What the commit changed. The fixer can forge a trailer, so the caller checks this diff too. */
  readonly diff: DiffStats;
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
  /** The uncommitted changes on `task.branch`, untracked files included. */
  diffStats(task: FixTaskState): Promise<DiffStats>;
  /** Commits every change for the current attempt and returns its SHA; a repeat returns the same. */
  commitFix(task: FixTaskState, message: string): Promise<string>;
  /**
   * The current attempt's commit when it is the tip of `task.branch`, found by its trailer, else
   * undefined. Read only: a step replayed after a crash uses it to find the commit it already made.
   */
  attemptCommit(task: FixTaskState): Promise<AttemptCommit | undefined>;
  /** Discards every uncommitted change on `task.branch`. */
  reset(task: FixTaskState): Promise<void>;
  /** Pushes `task.branch` (with a lease, as a retry replaces the last attempt); a no-op when done. */
  publish(task: FixTaskState): Promise<PublishResult>;
  /** Every `nightshift/` branch on the remote now, from any night. Read only: needs no prepared branch. */
  publishedBranches(): Promise<readonly string[]>;
}
