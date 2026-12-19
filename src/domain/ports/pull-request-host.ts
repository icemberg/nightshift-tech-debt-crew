export type PullRequestState = 'OPEN' | 'MERGED' | 'CLOSED';

export interface PullRequest {
  readonly number: number;
  readonly url: string;
  readonly state: PullRequestState;
}

export interface PullRequestDraft {
  readonly branch: string;
  readonly base: string;
  readonly title: string;
  readonly body: string;
}

/**
 * Pull requests on the code host (adapter: GhCliPullRequestHost).
 *
 * - Errors: TransientError on a timeout, HTTP 429 or 5xx; PermanentError on rejected auth, an
 *   unknown pull request, a merge conflict (code MERGE_CONFLICT), a merge the rules of the base
 *   branch block (MERGE_BLOCKED), a branch that moved on from the commit to merge (HEAD_MOVED),
 *   merging a closed pull request (PR_CLOSED) or closing a merged one (PR_MERGED).
 * - Idempotent: every method. A branch has at most one open pull request from the crew.
 * - Timeout: every call has the adapter's timeout.
 */
export interface PullRequestHost {
  /**
   * The open pull request from `branch`, whatever its base, or undefined. Read only. A pull request from
   * a fork does not count, even when its branch has the same name.
   */
  findOpen(branch: string): Promise<PullRequest | undefined>;
  /** The open pull request for `draft.branch`, opened from the draft when there is none. */
  findOrOpen(draft: PullRequestDraft): Promise<PullRequest>;
  /**
   * Merges the pull request, but only while its last commit is `sha`, the one that was verified.
   * Merging a merged one succeeds without doing anything.
   */
  merge(pr: number, sha: string): Promise<void>;
  /** Closes the pull request with a note: the compensating step. A closed one stays closed. */
  close(pr: number, note: string): Promise<void>;
}
