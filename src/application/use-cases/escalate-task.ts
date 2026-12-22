import type { TaskStatus } from '../../domain/model/task-status.ts';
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

  public async execute({ key, reason }: EscalateTaskInput): Promise<EscalateTaskResult> {
    const task = await loadTask(this.#ports.ledger, key);
    if (nextStepOf(task.status) === undefined) {
      await announceHandOver(this.#ports, task);
      return Object.freeze({ key, status: task.status });
    }
    const event = {
      type: 'escalate',
      reason: untrusted(reason, this.#maxUntrustedTextChars),
    } as const;
    const next = task.transition(event, this.#ports.clock.now());
    await record(this.#ports, next, { event: 'task.escalated', level: 'warn' });
    await announceHandOver(this.#ports, next);
    return Object.freeze({ key, status: next.status });
  }
}
