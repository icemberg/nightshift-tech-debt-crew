import { FixTask } from '../../domain/model/fix-task.ts';
import type { SonarIssue } from '../../domain/model/sonar-issue.ts';
import { isSafeIssueKey } from '../../domain/policies/branch-policy.ts';
import { isBudgetReached, spentUsd } from '../../domain/policies/budget.ts';
import type { IssueSpecification } from '../../domain/policies/issue-specification.ts';
import type { IssueSource } from '../../domain/ports/issue-source.ts';
import type { TaskLedger } from '../../domain/ports/task-ledger.ts';
import { retryTransient, type RetryContext } from '../retry.ts';

export interface ScoutIssuesPorts extends RetryContext {
  readonly issueSource: IssueSource;
  readonly ledger: TaskLedger;
}

export interface ScoutIssuesOptions {
  /** The safe-issue policy (ARCHITECTURE.md §5.3). */
  readonly policy: IssueSpecification;
  readonly maxTasksPerNight: number;
  readonly maxAttemptsPerTask: number;
  readonly maxRunUsd: number;
}

export interface ScoutResult {
  /** Keys queued by this run, in SonarQube's order. */
  readonly queued: readonly string[];
  /** Issues already in the ledger, or repeated in the list. */
  readonly alreadyKnown: number;
  /** Issues the policy refused, or whose key is unsafe. */
  readonly rejected: number;
  /** New, safe issues left out because MAX_TASKS_PER_NIGHT was reached. */
  readonly overCap: number;
  readonly budgetReached: boolean;
}

interface Selection {
  readonly picked: readonly SonarIssue[];
  readonly alreadyKnown: number;
  readonly rejected: number;
  readonly overCap: number;
}

/**
 * Queues tonight's new, safe issues (ARCHITECTURE.md §7). Idempotent: a key already in the ledger is
 * never queued again, and the tasks in the ledger count against MAX_TASKS_PER_NIGHT, so the cap holds
 * across restarts. Queues nothing once the budget is reached.
 */
export class ScoutIssues {
  readonly #ports: ScoutIssuesPorts;
  readonly #options: ScoutIssuesOptions;

  public constructor(ports: ScoutIssuesPorts, options: ScoutIssuesOptions) {
    this.#ports = ports;
    this.#options = options;
  }

  public async execute(): Promise<ScoutResult> {
    const { ledger, issueSource, runLog, clock } = this.#ports;
    if (isBudgetReached(spentUsd(await runLog.readAll()), this.#options.maxRunUsd)) {
      return this.#logged({ queued: [], alreadyKnown: 0, rejected: 0, overCap: 0 }, true);
    }
    const step = { name: 'issues.list' };
    const issues = await retryTransient(this.#ports, step, () => issueSource.listOpenIssues());
    const known = new Set((await ledger.all()).map((task) => task.issue.key));
    const selection = this.#select(issues, known);
    const options = { maxAttempts: this.#options.maxAttemptsPerTask, now: clock.now() };
    for (const issue of selection.picked) {
      await ledger.save(FixTask.queue(issue, options));
    }
    const queued = selection.picked.map((issue) => issue.key);
    return this.#logged({ ...selection, queued }, false);
  }

  #select(issues: readonly SonarIssue[], known: ReadonlySet<string>): Selection {
    const seen = new Set(known);
    const room = Math.max(0, this.#options.maxTasksPerNight - known.size);
    const picked: SonarIssue[] = [];
    let alreadyKnown = 0;
    let rejected = 0;
    let overCap = 0;
    for (const issue of issues) {
      if (!isSafeIssueKey(issue.key) || !this.#options.policy.isSatisfiedBy(issue)) {
        rejected += 1;
      } else if (seen.has(issue.key)) {
        alreadyKnown += 1;
      } else if (picked.length >= room) {
        overCap += 1;
      } else {
        seen.add(issue.key);
        picked.push(issue);
      }
    }
    return { picked, alreadyKnown, rejected, overCap };
  }

  async #logged(
    counts: Omit<ScoutResult, 'budgetReached'>,
    budgetReached: boolean,
  ): Promise<ScoutResult> {
    const result: ScoutResult = Object.freeze({
      queued: Object.freeze([...counts.queued]),
      alreadyKnown: counts.alreadyKnown,
      rejected: counts.rejected,
      overCap: counts.overCap,
      budgetReached,
    });
    await this.#ports.runLog.append({
      level: 'info',
      event: 'scout.selected',
      data: { ...result },
    });
    return result;
  }
}
