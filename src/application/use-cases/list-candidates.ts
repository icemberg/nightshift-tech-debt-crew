import type { SonarIssue } from '../../domain/model/sonar-issue.ts';
import { branchFor, isSafeIssueKey } from '../../domain/policies/branch-policy.ts';
import { isBudgetReached, nightSpend } from '../../domain/policies/budget.ts';
import type { IssueSpecification } from '../../domain/policies/issue-specification.ts';
import type { IssueSource } from '../../domain/ports/issue-source.ts';
import type { PullRequestHost } from '../../domain/ports/pull-request-host.ts';
import type { RunLog } from '../../domain/ports/run-log.ts';
import type { TaskLedger } from '../../domain/ports/task-ledger.ts';
import type { Workspace } from '../../domain/ports/workspace.ts';

/** Only the methods that read, so this use case cannot change the ledger, the log or GitHub. */
export interface ListCandidatesPorts {
  readonly issueSource: IssueSource;
  readonly ledger: Pick<TaskLedger, 'all'>;
  readonly runLog: Pick<RunLog, 'readAll'>;
  readonly workspace: Pick<Workspace, 'publishedBranches'>;
  readonly pullRequests: Pick<PullRequestHost, 'findOpen'>;
}

export interface ListCandidatesOptions {
  /** The safe-issue policy (ARCHITECTURE.md §5.3). */
  readonly policy: IssueSpecification;
  readonly maxTasksPerNight: number;
  readonly maxRunUsd: number;
}

/** Why issues were left out. */
export interface SelectionCounts {
  /** Issues already in the ledger, or repeated in the list. */
  readonly alreadyKnown: number;
  /** Issues the policy refused, or whose key is unsafe. */
  readonly rejected: number;
  /** Issues whose branch or open pull request, from an earlier night, is still on the code host. */
  readonly alreadyPublished: number;
  /** New, safe issues left out because MAX_TASKS_PER_NIGHT was reached. */
  readonly overCap: number;
  readonly budgetReached: boolean;
}

export interface CandidateList extends SelectionCounts {
  /** The issues that may be queued now, in SonarQube's order. */
  readonly candidates: readonly SonarIssue[];
}

const BUDGET_REACHED: CandidateList = Object.freeze({
  candidates: Object.freeze([]),
  alreadyKnown: 0,
  rejected: 0,
  alreadyPublished: 0,
  overCap: 0,
  budgetReached: true,
});

/**
 * Selects the new, safe issues that may be queued now (ARCHITECTURE.md §7). Read only. The tasks in the
 * ledger count against MAX_TASKS_PER_NIGHT, so the cap holds across restarts. Each night has a ledger of
 * its own, so what earlier nights did is read from the code host: an issue whose branch or open pull
 * request is still there is left out, and its fix is never paid for twice. Selects nothing, and asks
 * nothing outside, once the budget is reached.
 */
export class ListCandidates {
  readonly #ports: ListCandidatesPorts;
  readonly #options: ListCandidatesOptions;

  public constructor(ports: ListCandidatesPorts, options: ListCandidatesOptions) {
    this.#ports = ports;
    this.#options = options;
  }

  public async execute(): Promise<CandidateList> {
    const { issueSource, ledger, runLog, workspace } = this.#ports;
    if (isBudgetReached(nightSpend(await runLog.readAll()), this.#options.maxRunUsd)) {
      return BUDGET_REACHED;
    }
    const issues = await issueSource.listOpenIssues();
    const known = new Set((await ledger.all()).map((task) => task.issue.key));
    const published = new Set(await workspace.publishedBranches());
    return this.#select(issues, known, published);
  }

  async #select(
    issues: readonly SonarIssue[],
    known: ReadonlySet<string>,
    published: ReadonlySet<string>,
  ): Promise<CandidateList> {
    const seen = new Set(known);
    const room = Math.max(0, this.#options.maxTasksPerNight - known.size);
    const candidates: SonarIssue[] = [];
    const counts = { alreadyKnown: 0, rejected: 0, alreadyPublished: 0, overCap: 0 };
    for (const issue of issues) {
      if (!isSafeIssueKey(issue.key) || !this.#options.policy.isSatisfiedBy(issue)) {
        counts.rejected += 1;
      } else if (seen.has(issue.key)) {
        counts.alreadyKnown += 1;
      } else if (candidates.length >= room) {
        counts.overCap += 1;
      } else if (await this.#isPublished(branchFor(issue.key), published)) {
        counts.alreadyPublished += 1;
      } else {
        seen.add(issue.key);
        candidates.push(issue);
      }
    }
    return Object.freeze({
      candidates: Object.freeze(candidates),
      ...counts,
      budgetReached: false,
    });
  }

  /** Asks for a pull request only when the branch is not there: that is one more call for each issue. */
  async #isPublished(branch: string, published: ReadonlySet<string>): Promise<boolean> {
    return published.has(branch) || (await this.#ports.pullRequests.findOpen(branch)) !== undefined;
  }
}
