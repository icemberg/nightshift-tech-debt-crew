import type { NightSpend } from '../policies/budget.ts';
import type { NightTimes } from '../policies/night-times.ts';
import { pullRequestTitle } from '../policies/pull-request-text.ts';
import { leftOutRules, type LeftOutRule } from '../policies/rule-record.ts';
import type { FixTaskState } from './fix-task.ts';
import { TASK_STATUSES, type TaskStatus } from './task-status.ts';

export interface NeedsHumanEntry {
  readonly key: string;
  readonly rule: string;
  readonly message: string;
  readonly component: string;
  readonly line?: number | undefined;
  readonly reason?: string | undefined;
  readonly pullRequestUrl?: string | undefined;
}

export interface ReadyEntry {
  readonly key: string;
  /** The title of its pull request. */
  readonly title: string;
  readonly pullRequestUrl?: string | undefined;
}

/** A pull request that today's checks of a fix would not let pass without a word. */
export interface FlaggedPullRequest extends ReadyEntry {
  readonly reasons: readonly string[];
}

export interface CarefulReviews {
  readonly flagged: readonly FlaggedPullRequest[];
  /** The pull requests whose commit could not be read, so nobody can say. */
  readonly unchecked: number;
}

/** Hand-overs that say the same is wrong, so one decision may settle them all. */
export interface HandOverGroup {
  readonly rule: string;
  readonly message: string;
  readonly entries: readonly NeedsHumanEntry[];
}

/** Input to the morning report. Everything comes from the ledger and the run log, never from a model's claim. */
export interface NightSummary {
  readonly countsByStatus: Readonly<Record<TaskStatus, number>>;
  readonly totalTasks: number;
  readonly needsHuman: readonly NeedsHumanEntry[];
  readonly ready: readonly ReadyEntry[];
  readonly leftOutRules: readonly LeftOutRule[];
  readonly recoveredCrashes: number;
  readonly spend: NightSpend;
  /** Undefined when no shift ran. */
  readonly times?: NightTimes | undefined;
}

export type NightExtras = Pick<NightSummary, 'recoveredCrashes' | 'spend' | 'times'>;

export function summarizeNight(tasks: readonly FixTaskState[], extras: NightExtras): NightSummary {
  const counts = TASK_STATUSES.map((status) => [
    status,
    tasks.filter((task) => task.status === status).length,
  ]);
  return Object.freeze({
    countsByStatus: Object.freeze(Object.fromEntries(counts) as Record<TaskStatus, number>),
    totalTasks: tasks.length,
    needsHuman: Object.freeze(
      tasks.filter(({ status }) => status === 'NEEDS_HUMAN').map(needsHumanEntry),
    ),
    ready: Object.freeze(tasks.filter(({ status }) => status === 'READY').map(readyEntry)),
    leftOutRules: leftOutRules(tasks),
    recoveredCrashes: extras.recoveredCrashes,
    spend: extras.spend,
    times: extras.times,
  });
}

/** Groups by rule and message, the largest group first. */
export function handOverGroups(entries: readonly NeedsHumanEntry[]): readonly HandOverGroup[] {
  const groups = new Map<string, NeedsHumanEntry[]>();
  for (const entry of entries) {
    const id = JSON.stringify([entry.rule, entry.message]);
    groups.set(id, [...(groups.get(id) ?? []), entry]);
  }
  return [...groups.values()]
    .flatMap((group) => {
      const [first] = group;
      return first === undefined
        ? []
        : [{ rule: first.rule, message: first.message, entries: group }];
    })
    .toSorted((left, right) => right.entries.length - left.entries.length);
}

function needsHumanEntry({ issue, lastFeedback, pullRequestUrl }: FixTaskState): NeedsHumanEntry {
  const { key, rule, message, component, line } = issue;
  return Object.freeze({
    ...{ key, rule, message, component, line },
    reason: lastFeedback,
    pullRequestUrl,
  });
}

/** A task by its pull request. */
export function readyEntry({ issue, attempts, pullRequestUrl }: FixTaskState): ReadyEntry {
  const title = pullRequestTitle(issue, attempts.at(-1)?.description);
  return Object.freeze({ key: issue.key, title, pullRequestUrl });
}
