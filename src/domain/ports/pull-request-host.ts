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

/** What the host shows of a pull request. */
export interface PullRequestView extends PullRequest {
  readonly branch: string;
  /** The commit its branch ends in now. */
  readonly headSha: string;
  /** True when the branch is in someone's fork, whatever its name. */
  readonly isFromFork: boolean;
  readonly title: string;
  readonly body: string;
  readonly labels: readonly string[];
  /** The comments of the crew's own account, oldest first. */
  readonly ownComments: readonly string[];
}

/** A comment that is written once: `text` holds `marker`, by which it is found again. */
export interface MarkedComment {
  readonly marker: string;
  readonly text: string;
}

export interface Label {
  readonly name: string;
  /** Six hex digits. Like the description, only used when the repository does not have the label yet. */
  readonly color: string;
  readonly description: string;
}

/**
 * Pull requests on the code host (adapter: GhCliPullRequestHost).
 *
 * - Errors: TransientError on a timeout or HTTP 5xx, RateLimitedError when no shift waits for the limit; PermanentError on rejected auth, an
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
  /** Read only. */
  view(pr: number): Promise<PullRequestView>;
  /** Gives the pull request this title and body. False when it has them already, and then writes nothing. */
  describe(pr: number, text: Pick<PullRequestDraft, 'title' | 'body'>): Promise<boolean>;
  /** False when a comment of the crew's own account has the marker already. */
  commentOnce(pr: number, comment: MarkedComment): Promise<boolean>;
  /** Adds the label, made first when the repository has none of that name. False when it was there. */
  addLabel(pr: number, label: Label): Promise<boolean>;
  /**
   * Merges the pull request, but only while its last commit is `sha`, the one that was verified.
   * Merging a merged one succeeds without doing anything.
   */
  merge(pr: number, sha: string): Promise<void>;
  /** Closes the pull request with a note: the compensating step. A closed one stays closed. */
  close(pr: number, note: string): Promise<void>;
}
