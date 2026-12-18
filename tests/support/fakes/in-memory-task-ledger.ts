import type { FixTaskState } from '../../../src/domain/model/fix-task.ts';
import type { TaskLedger } from '../../../src/domain/ports/task-ledger.ts';
import { settle } from './settle.ts';

/** A TaskLedger in a Map: upserts by issue key and keeps the order each task was first saved. */
export class InMemoryTaskLedger implements TaskLedger {
  private readonly tasks = new Map<string, FixTaskState>();

  public get(key: string): Promise<FixTaskState | undefined> {
    return settle(() => this.tasks.get(key));
  }

  public all(): Promise<readonly FixTaskState[]> {
    return settle(() => Object.freeze([...this.tasks.values()]));
  }

  public save(task: FixTaskState): Promise<void> {
    return settle(() => {
      this.tasks.set(task.issue.key, task);
    });
  }
}
