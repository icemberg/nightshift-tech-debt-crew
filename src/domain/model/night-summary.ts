import type { NightSpend } from '../policies/budget.ts';
import type { FixTaskState } from './fix-task.ts';
import { TASK_STATUSES, type TaskStatus } from './task-status.ts';

export interface NeedsHumanEntry {
  readonly key: string;
  readonly reason?: string | undefined;
}

/** Input to the morning report. Every number comes from the ledger, never from a model. */
export interface NightSummary {
  readonly countsByStatus: Readonly<Record<TaskStatus, number>>;
  readonly totalTasks: number;
  readonly needsHuman: readonly NeedsHumanEntry[];
  readonly recoveredCrashes: number;
  readonly spend: NightSpend;
}

export interface NightExtras {
  readonly recoveredCrashes: number;
  readonly spend: NightSpend;
}

export function summarizeNight(tasks: readonly FixTaskState[], extras: NightExtras): NightSummary {
  const counts = TASK_STATUSES.map((status) => [
    status,
    tasks.filter((task) => task.status === status).length,
  ]);
  const needsHuman = tasks
    .filter((task) => task.status === 'NEEDS_HUMAN')
    .map((task) => Object.freeze({ key: task.issue.key, reason: task.lastFeedback }));
  return Object.freeze({
    countsByStatus: Object.freeze(Object.fromEntries(counts) as Record<TaskStatus, number>),
    totalTasks: tasks.length,
    needsHuman: Object.freeze(needsHuman),
    recoveredCrashes: extras.recoveredCrashes,
    spend: extras.spend,
  });
}
