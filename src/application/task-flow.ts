import { TaskNotFoundError } from '../domain/errors.ts';
import { FixTask } from '../domain/model/fix-task.ts';
import type { TaskEvent } from '../domain/policies/task-state-machine.ts';
import { truncateUntrusted } from '../domain/policies/untrusted-text.ts';
import type { HandedOverIssues } from '../domain/ports/handed-over-issues.ts';
import type { RunLevel, RunLog } from '../domain/ports/run-log.ts';
import type { TaskLedger } from '../domain/ports/task-ledger.ts';

// Steps every use case shares: load a task, move it on, and save it before logging it.

export interface TaskStore {
  readonly ledger: TaskLedger;
  readonly runLog: RunLog;
  readonly handedOver: HandedOverIssues;
}

export interface LogEntry {
  /** A stable event name, e.g. `fix.completed`. */
  readonly event: string;
  readonly level?: RunLevel;
  readonly data?: Readonly<Record<string, unknown>>;
}

/** @throws TaskNotFoundError when the ledger has no task for this key. */
export async function loadTask(ledger: TaskLedger, key: string): Promise<FixTask> {
  const state = await ledger.get(key);
  if (state === undefined) {
    throw new TaskNotFoundError(key);
  }
  return FixTask.restore(state);
}

/**
 * The task after this event. A task that becomes RETRYABLE with no attempt left is escalated at
 * once, so RETRYABLE always means another attempt may start.
 */
export function advance(task: FixTask, event: TaskEvent, now: Date): FixTask {
  const next = task.transition(event, now);
  if (next.status !== 'RETRYABLE' || next.attempts.length < next.maxAttempts) {
    return next;
  }
  const used = `${String(next.attempts.length)} of ${String(next.maxAttempts)}`;
  const reason = `Attempts exhausted (${used}). Last feedback: ${next.lastFeedback ?? 'none'}`;
  return next.transition({ type: 'escalate', reason }, now);
}

/**
 * Saves the task, then logs the entry, so the log only ever describes saved state. A task that has
 * just become READY or NEEDS_HUMAN also gets its `task.ready` or `task.needs_human` event. An issue whose fix a
 * person must decide about is remembered for later nights.
 */
export async function record(store: TaskStore, task: FixTask, entry: LogEntry): Promise<void> {
  if (task.status === 'NEEDS_HUMAN' && task.handOverCause === 'fix') {
    // Before the ledger: once that says the task is done, a crash would leave nobody to add it.
    await store.handedOver.add(task.key, task.updatedAt);
  }
  await store.ledger.save(task);
  const taskKey = task.key;
  const data = { status: task.status, ...entry.data };
  await store.runLog.append({ level: entry.level ?? 'info', event: entry.event, taskKey, data });
  const pullRequestUrl = task.pullRequestUrl;
  if (task.status === 'READY') {
    await store.runLog.append({
      level: 'info',
      event: 'task.ready',
      taskKey,
      data: { pullRequestUrl },
    });
  }
  if (task.status === 'NEEDS_HUMAN') {
    const humanData = { reason: task.lastFeedback, pullRequestUrl };
    await store.runLog.append({
      level: 'warn',
      event: 'task.needs_human',
      taskKey,
      data: humanData,
    });
  }
}

/** The commit message of a fix: allow-listed rule and safe key only. */
export function fixTitle(task: FixTask): string {
  return `fix: ${task.issue.rule} (${task.key})`;
}

/** Untrusted text cut to the budget, with the visible marker where it was cut. */
export function untrusted(text: string, maxChars: number): string {
  return truncateUntrusted(text, maxChars).text;
}
