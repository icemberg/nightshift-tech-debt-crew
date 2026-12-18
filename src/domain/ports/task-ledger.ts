import type { FixTaskState } from '../model/fix-task.ts';

/**
 * The domain's memory: every task of the night, by issue key (adapter: FileTaskLedger).
 *
 * - Errors: PermanentError when the store is unreadable, fails validation, or cannot be written.
 * - Idempotent: `save` upserts by key, so saving the same task twice leaves one copy. It is
 *   atomic: after a crash the store holds the old task or the new one, never a mix.
 * - Timeout: none; the store is local.
 */
export interface TaskLedger {
  /** The task for this issue key, or undefined when there is none. */
  get(key: string): Promise<FixTaskState | undefined>;
  /** Every task, in the order each was first saved. */
  all(): Promise<readonly FixTaskState[]>;
  save(task: FixTaskState): Promise<void>;
}
