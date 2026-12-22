import { PermanentError } from '../../../src/domain/errors.ts';
import type {
  Label,
  MarkedComment,
  PullRequest,
  PullRequestDraft,
  PullRequestHost,
  PullRequestState,
  PullRequestView,
} from '../../../src/domain/ports/pull-request-host.ts';
import { settle } from './settle.ts';

export interface FakePullRequest extends PullRequest {
  readonly draft: PullRequestDraft;
  readonly closeNote: string | undefined;
  /** What the crew wrote. */
  readonly comments: readonly string[];
  readonly labels: readonly string[];
  readonly isFromFork: boolean;
}

/** Pull requests in a Map, numbered from 1, with the same refusals as the real host. */
export class FakePullRequestHost implements PullRequestHost {
  private readonly prs = new Map<number, FakePullRequest>();
  private readonly refusals = new Map<number, 'MERGE_CONFLICT' | 'MERGE_BLOCKED'>();
  private readonly headOf: (branch: string) => string | undefined;

  /** `headOf` gives the commit a branch points at on the host. */
  public constructor(headOf: (branch: string) => string | undefined) {
    this.headOf = headOf;
  }

  public findOpen(branch: string): Promise<PullRequest | undefined> {
    return settle(() => {
      const pr = this.openFrom(branch);
      return pr === undefined ? undefined : shown(pr);
    });
  }

  public findOrOpen(draft: PullRequestDraft): Promise<PullRequest> {
    return settle(() => shown(this.openFrom(draft.branch) ?? this.open(draft)));
  }

  public view(pr: number): Promise<PullRequestView> {
    return settle(() => {
      const { number, url, state, draft, comments, labels, isFromFork } = this.find(pr);
      const { branch, title, body } = draft;
      const headSha = this.headOf(branch) ?? '';
      const text = { title, body, labels, ownComments: comments };
      return Object.freeze({ number, url, state, branch, headSha, isFromFork, ...text });
    });
  }

  public describe(
    pr: number,
    { title, body }: Pick<PullRequestDraft, 'title' | 'body'>,
  ): Promise<boolean> {
    return settle(() => {
      const { draft } = this.find(pr);
      return this.change(pr, draft.title !== title || draft.body !== body, {
        draft: Object.freeze({ ...draft, title, body }),
      });
    });
  }

  public commentOnce(pr: number, { marker, text }: MarkedComment): Promise<boolean> {
    return settle(() => {
      const { comments } = this.find(pr);
      const isNew = !comments.some((comment) => comment.includes(marker));
      return this.change(pr, isNew, { comments: [...comments, text] });
    });
  }

  public addLabel(pr: number, { name }: Label): Promise<boolean> {
    return settle(() => {
      const { labels } = this.find(pr);
      return this.change(pr, !labels.includes(name), { labels: [...labels, name] });
    });
  }

  public merge(pr: number, sha: string): Promise<void> {
    return settle(() => {
      const found = this.find(pr);
      if (found.state === 'MERGED') {
        return;
      }
      if (found.state === 'CLOSED') {
        throw new PermanentError('PR_CLOSED', `Pull request #${String(pr)} is closed`);
      }
      if (this.headOf(found.draft.branch) !== sha) {
        throw new PermanentError('HEAD_MOVED', `Pull request #${String(pr)} has another commit`);
      }
      const refusal = this.refusals.get(pr);
      if (refusal !== undefined) {
        throw new PermanentError(refusal, `Pull request #${String(pr)} cannot be merged`);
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
    this.refusals.set(pr, 'MERGE_CONFLICT');
  }

  /** Makes the rules of the base branch refuse the merge, as a missing review would. */
  public block(pr: number): void {
    this.refusals.set(pr, 'MERGE_BLOCKED');
  }

  /** Gives the pull request another branch, as if the number were someone else's. */
  public rename(pr: number, branch: string): void {
    const { draft } = this.find(pr);
    this.change(pr, true, { draft: Object.freeze({ ...draft, branch }) });
  }

  public moveToFork(pr: number): void {
    this.change(pr, true, { isFromFork: true });
  }

  public pullRequests(): readonly FakePullRequest[] {
    return [...this.prs.values()];
  }

  private openFrom(branch: string): FakePullRequest | undefined {
    return this.pullRequests().find((pr) => pr.state === 'OPEN' && pr.draft.branch === branch);
  }

  private open(draft: PullRequestDraft): FakePullRequest {
    const number = this.prs.size + 1;
    const pr: FakePullRequest = Object.freeze({
      number,
      url: `https://github.com/example/target/pull/${String(number)}`,
      state: 'OPEN',
      draft: Object.freeze({ ...draft }),
      closeNote: undefined,
      comments: [],
      labels: [],
      isFromFork: false,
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
    this.change(pr.number, true, { state, closeNote });
  }

  /** Applies the changes when they are wanted, and says whether they were. */
  private change(pr: number, wanted: boolean, changes: Partial<FakePullRequest>): boolean {
    if (wanted) {
      this.prs.set(pr, Object.freeze({ ...this.find(pr), ...changes }));
    }
    return wanted;
  }
}

function shown({ number, url, state }: FakePullRequest): PullRequest {
  return Object.freeze({ number, url, state });
}
