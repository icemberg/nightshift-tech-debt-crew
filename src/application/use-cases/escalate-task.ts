import type { HandOverCause } from '../../domain/model/hand-over-cause.ts';
import type { TaskStatus } from '../../domain/model/task-status.ts';
import { markDispute } from '../../domain/policies/disputed-finding.ts';
import { nextStepOf } from '../../domain/policies/next-step.ts';
import type { Clock } from '../../domain/ports/clock.ts';
import { announceHandOver, type PullRequestUpdatePorts } from '../pull-request-updates.ts';
import { loadTask, record, untrusted, type TaskStore } from '../task-flow.ts';

export interface EscalateTaskPorts extends TaskStore, PullRequestUpdatePorts {
  readonly clock: Clock;
}

export interface EscalateTaskInput {
  readonly key: string;
  /** Why a person must look: from a model or an error, so it is cut to the budget. */
  readonly reason: string;
  /** Its author says that SonarQube is wrong. Code also finds that out from the words of the reason. */
  readonly disputesSonarQube?: boolean | undefined;
  /** `fix` unless the caller knows that it was the crew, or something outside. */
  readonly cause?: HandOverCause | undefined;
}

export interface EscalateTaskResult {
  readonly key: string;
  readonly status: TaskStatus;
}

/**
 * Hands a task to a human (ARCHITECTURE.md §8), and says why on its open pull request. Idempotent: a task the crew is already done with keeps its
 * status, so a verified fix is never turned back into a failure.
 */
export class EscalateTask {
  readonly #ports: EscalateTaskPorts;
  readonly #maxUntrustedTextChars: number;

  public constructor(
    ports: EscalateTaskPorts,
    options: { readonly maxUntrustedTextChars: number },
  ) {
    this.#ports = ports;
    this.#maxUntrustedTextChars = options.maxUntrustedTextChars;
  }

  public async execute(input: EscalateTaskInput): Promise<EscalateTaskResult> {
    const { key, cause, disputesSonarQube = false } = input;
    const task = await loadTask(this.#ports.ledger, key);
    if (nextStepOf(task.status) === undefined) {
      await announceHandOver(this.#ports, task);
      return Object.freeze({ key, status: task.status });
    }
    // Marked before it is cut, so that the mark stays.
    const marked = markDispute(input.reason, disputesSonarQube);
    const reason = untrusted(marked, this.#maxUntrustedTextChars);
    const next = task.transition({ type: 'escalate', reason, cause }, this.#ports.clock.now());
    await record(this.#ports, next, { event: 'task.escalated', level: 'warn' });
    await announceHandOver(this.#ports, next);
    return Object.freeze({ key, status: next.status });
  }
}
