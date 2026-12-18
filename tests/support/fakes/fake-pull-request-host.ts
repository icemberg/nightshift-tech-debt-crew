import { PermanentError } from '../../../src/domain/errors.ts';
import type {
  PullRequest,
  PullRequestDraft,
  PullRequestHost,
  PullRequestState,
} from '../../../src/domain/ports/pull-request-host.ts';
import { settle } from './settle.ts';

export interface FakePullRequest extends PullRequest {
  readonly draft: PullRequestDraft;
  readonly closeNote: string | undefined;
}

/** Pull requests in a Map, numbered from 1, with the same refusals as the real host. */
export class FakePullRequestHost implements PullRequestHost {
  private readonly prs = new Map<number, FakePullRequest>();
  private readonly conflicted = new Set<number>();

  public findOrOpen(draft: PullRequestDraft): Promise<PullRequest> {
    return settle(() => {
      const pr =
        [...this.prs.values()].find(
          (candidate) => candidate.state === 'OPEN' && candidate.draft.branch === draft.branch,
        ) ?? this.open(draft);
      return Object.freeze({ number: pr.number, url: pr.url, state: pr.state });
    });
  }

  public merge(pr: number): Promise<void> {
    return settle(() => {
      const found = this.find(pr);
      if (found.state === 'MERGED') {
        return;
      }
      if (found.state === 'CLOSED') {
        throw new PermanentError('PR_CLOSED', `Pull request #${String(pr)} is closed`);
      }
      if (this.conflicted.has(pr)) {
        throw new PermanentError('MERGE_CONFLICT', `Pull request #${String(pr)} has conflicts`);
      }
      this.update(found, 'MERGED', undefined);
    });
  }

  public close(pr: number, note: string): Promise<void> {
    return settle(() => {
      const found = this.find(pr);
      if (found.state === 'MERGED') {
        throw new PermanentError('PR_MERGED', `Pull request #${String(pr)} is already merged`);
      }
      if (found.state === 'OPEN') {
        this.update(found, 'CLOSED', note);
      }
    });
  }

  /** Makes the pull request unmergeable, as a conflicting change to its base would. */
  public conflict(pr: number): void {
    this.conflicted.add(pr);
  }

  public pullRequests(): readonly FakePullRequest[] {
    return [...this.prs.values()];
  }

  private open(draft: PullRequestDraft): FakePullRequest {
    const number = this.prs.size + 1;
    const pr: FakePullRequest = Object.freeze({
      number,
      url: `https://github.com/example/target/pull/${String(number)}`,
      state: 'OPEN',
      draft: Object.freeze({ ...draft }),
      closeNote: undefined,
    });
    this.prs.set(number, pr);
    return pr;
  }

  private find(pr: number): FakePullRequest {
    const found = this.prs.get(pr);
    if (found === undefined) {
      throw new PermanentError('PR_NOT_FOUND', `No pull request #${String(pr)}`);
    }
    return found;
  }

  private update(
    pr: FakePullRequest,
    state: PullRequestState,
    closeNote: string | undefined,
  ): void {
    this.prs.set(pr.number, Object.freeze({ ...pr, state, closeNote }));
  }
}
