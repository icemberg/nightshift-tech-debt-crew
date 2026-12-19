import type { SonarIssue } from '../../domain/model/sonar-issue.ts';
import { isSafeIssueKey } from '../../domain/policies/branch-policy.ts';
import { isBudgetReached, spentUsd } from '../../domain/policies/budget.ts';
import type { IssueSpecification } from '../../domain/policies/issue-specification.ts';
import type { IssueSource } from '../../domain/ports/issue-source.ts';
import type { RunLog } from '../../domain/ports/run-log.ts';
import type { TaskLedger } from '../../domain/ports/task-ledger.ts';

/** Only the reading half of the ledger and the log, so this use case cannot write to either. */
export interface ListCandidatesPorts {
  readonly issueSource: IssueSource;
  readonly ledger: Pick<TaskLedger, 'all'>;
  readonly runLog: Pick<RunLog, 'readAll'>;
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
  overCap: 0,
  budgetReached: true,
});

/**
 * Selects the new, safe issues that may be queued now (ARCHITECTURE.md §7). Read only. The tasks in the
 * ledger count against MAX_TASKS_PER_NIGHT, so the cap holds across restarts. Selects nothing, and asks
 * SonarQube nothing, once the budget is reached.
 */
export class ListCandidates {
  readonly #ports: ListCandidatesPorts;
  readonly #options: ListCandidatesOptions;

  public constructor(ports: ListCandidatesPorts, options: ListCandidatesOptions) {
    this.#ports = ports;
    this.#options = options;
  }

  public async execute(): Promise<CandidateList> {
    const { issueSource, ledger, runLog } = this.#ports;
    if (isBudgetReached(spentUsd(await runLog.readAll()), this.#options.maxRunUsd)) {
      return BUDGET_REACHED;
    }
    const issues = await issueSource.listOpenIssues();
    const known = new Set((await ledger.all()).map((task) => task.issue.key));
    return this.#select(issues, known);
  }

  #select(issues: readonly SonarIssue[], known: ReadonlySet<string>): CandidateList {
    const seen = new Set(known);
    const room = Math.max(0, this.#options.maxTasksPerNight - known.size);
    const candidates: SonarIssue[] = [];
    let alreadyKnown = 0;
    let rejected = 0;
    let overCap = 0;
    for (const issue of issues) {
      if (!isSafeIssueKey(issue.key) || !this.#options.policy.isSatisfiedBy(issue)) {
        rejected += 1;
      } else if (seen.has(issue.key)) {
        alreadyKnown += 1;
      } else if (candidates.length >= room) {
        overCap += 1;
      } else {
        seen.add(issue.key);
        candidates.push(issue);
      }
    }
    return Object.freeze({
      candidates: Object.freeze(candidates),
      alreadyKnown,
      rejected,
      overCap,
      budgetReached: false,
    });
  }
}
