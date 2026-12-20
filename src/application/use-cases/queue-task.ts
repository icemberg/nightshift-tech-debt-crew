import { FixTask } from '../../domain/model/fix-task.ts';
import type { SonarIssue } from '../../domain/model/sonar-issue.ts';
import { isBudgetReached, nightSpend } from '../../domain/policies/budget.ts';
import type { Clock } from '../../domain/ports/clock.ts';
import { record, untrusted, type TaskStore } from '../task-flow.ts';

export interface QueueTaskPorts extends TaskStore {
  readonly clock: Clock;
}

export interface QueueTaskOptions {
  readonly maxTasksPerNight: number;
  readonly maxAttemptsPerTask: number;
  readonly maxRunUsd: number;
  readonly maxUntrustedTextChars: number;
}

export interface QueueTaskInput {
  /** What the Scout chose: checked against the candidates, never trusted. */
  readonly key: string;
  readonly brief: string;
  /** The issues ListCandidates selected for this Scout run. Nothing else can be queued. */
  readonly candidates: readonly SonarIssue[];
}

export type QueueTaskOutcome =
  'QUEUED' | 'ALREADY_QUEUED' | 'NOT_A_CANDIDATE' | 'CAP_REACHED' | 'BUDGET_REACHED';

export interface QueueTaskResult {
  readonly key: string;
  readonly outcome: QueueTaskOutcome;
}

/**
 * Queues one issue the Scout chose, with its brief (ARCHITECTURE.md §8). The issue's facts come from the
 * candidates, never from the model. The nightly cap and the budget are checked again here, because the
 * candidates may be older than the last task. Idempotent: an issue in the ledger is never queued again.
 */
export class QueueTask {
  readonly #ports: QueueTaskPorts;
  readonly #options: QueueTaskOptions;

  public constructor(ports: QueueTaskPorts, options: QueueTaskOptions) {
    this.#ports = ports;
    this.#options = options;
  }

  public async execute(input: QueueTaskInput): Promise<QueueTaskResult> {
    const outcome = await this.#queue(input);
    return Object.freeze({ key: input.key, outcome });
  }

  async #queue({ key, brief, candidates }: QueueTaskInput): Promise<QueueTaskOutcome> {
    const { ledger, runLog, clock } = this.#ports;
    const { maxTasksPerNight, maxAttemptsPerTask, maxRunUsd } = this.#options;
    const tasks = await ledger.all();
    if (tasks.some((task) => task.issue.key === key)) {
      return 'ALREADY_QUEUED';
    }
    const issue = candidates.find((candidate) => candidate.key === key);
    if (issue === undefined) {
      return 'NOT_A_CANDIDATE';
    }
    if (tasks.length >= maxTasksPerNight) {
      return 'CAP_REACHED';
    }
    if (isBudgetReached(nightSpend(await runLog.readAll()), maxRunUsd)) {
      return 'BUDGET_REACHED';
    }
    const task = FixTask.queue(issue, {
      maxAttempts: maxAttemptsPerTask,
      now: clock.now(),
      brief: untrusted(brief, this.#options.maxUntrustedTextChars),
    });
    await record(this.#ports, task, { event: 'task.queued', data: { rule: issue.rule } });
    return 'QUEUED';
  }
}
