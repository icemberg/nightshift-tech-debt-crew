import { FixTask } from '../../domain/model/fix-task.ts';
import { SCOUT_SELECTED_EVENT } from '../../domain/policies/scout-round.ts';
import type { TaskLedger } from '../../domain/ports/task-ledger.ts';
import type { Clock } from '../../domain/ports/clock.ts';
import type { RunLog } from '../../domain/ports/run-log.ts';
import {
  ListCandidates,
  type CandidateList,
  type ListCandidatesOptions,
  type ListCandidatesPorts,
  type SelectionCounts,
} from './list-candidates.ts';

export interface ScoutIssuesPorts extends Pick<
  ListCandidatesPorts,
  'issueSource' | 'workspace' | 'pullRequests' | 'handedOver'
> {
  readonly clock: Clock;
  readonly runLog: RunLog;
  readonly ledger: TaskLedger;
}

export interface ScoutIssuesOptions extends ListCandidatesOptions {
  readonly maxAttemptsPerTask: number;
}

export interface ScoutResult extends SelectionCounts, Pick<CandidateList, 'records'> {
  /** Keys queued by this run, in SonarQube's order. */
  readonly queued: readonly string[];
}

/**
 * Queues tonight's new, safe issues (ARCHITECTURE.md §7): exactly the ones ListCandidates selects.
 * Idempotent: a key already in the ledger is never queued again, nor is one an earlier night published.
 * Queues nothing once the budget is reached, or when the code host cannot say what is published.
 */
export class ScoutIssues {
  readonly #ports: ScoutIssuesPorts;
  readonly #options: ScoutIssuesOptions;
  readonly #candidates: ListCandidates;

  public constructor(ports: ScoutIssuesPorts, options: ScoutIssuesOptions) {
    this.#ports = ports;
    this.#options = options;
    this.#candidates = new ListCandidates(ports, options);
  }

  public async execute(): Promise<ScoutResult> {
    const { ledger, runLog, clock } = this.#ports;
    const { candidates, ...counts } = await this.#candidates.execute();
    const options = { maxAttempts: this.#options.maxAttemptsPerTask, now: clock.now() };
    for (const issue of candidates) {
      await ledger.save(FixTask.queue(issue, options));
    }
    const queued = Object.freeze(candidates.map((issue) => issue.key));
    const result: ScoutResult = Object.freeze({ queued, ...counts });
    await runLog.append({ level: 'info', event: SCOUT_SELECTED_EVENT, data: { ...result } });
    return result;
  }
}
