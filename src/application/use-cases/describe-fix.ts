import type { FixDescription } from '../../domain/model/fix-description.ts';
import type { TaskStatus } from '../../domain/model/task-status.ts';
import type { Clock } from '../../domain/ports/clock.ts';
import { loadTask, record, type TaskStore } from '../task-flow.ts';

export interface DescribeFixPorts extends TaskStore {
  readonly clock: Clock;
}

export interface DescribeFixInput {
  readonly key: string;
  readonly attempt: number;
  /** Text from a model. It is kept as it is, and made inert where it is shown (pullRequestText). */
  readonly description: FixDescription;
}

export interface DescribeFixResult {
  readonly key: string;
  readonly status: TaskStatus;
  /** NOT_FIXED: this attempt has no commit that waits to be verified, so there is nothing to describe. */
  readonly outcome: 'DESCRIBED' | 'NOT_FIXED';
}

/** Keeps what the Fixer says about the fix it made, for the pull request. Idempotent. */
export class DescribeFix {
  readonly #ports: DescribeFixPorts;

  public constructor(ports: DescribeFixPorts) {
    this.#ports = ports;
  }

  public async execute(input: DescribeFixInput): Promise<DescribeFixResult> {
    const { key, attempt, description } = input;
    const task = await loadTask(this.#ports.ledger, key);
    if (task.status !== 'FIXED' || task.attempts.length !== attempt) {
      return Object.freeze({ key, status: task.status, outcome: 'NOT_FIXED' });
    }
    if (!isSame(task.currentAttempt?.description, description)) {
      const next = task.transition({ type: 'fix_described', description }, this.#ports.clock.now());
      await record(this.#ports, next, { event: 'fix.described', data: { attempt } });
    }
    return Object.freeze({ key, status: task.status, outcome: 'DESCRIBED' });
  }
}

function isSame(old: FixDescription | undefined, description: FixDescription): boolean {
  return (
    old?.change === description.change &&
    old.risk === description.risk &&
    old.summary === description.summary &&
    old.behaviourChange === description.behaviourChange
  );
}
