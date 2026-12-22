import type { FixTaskState } from '../model/fix-task.ts';
import type { TaskStatus } from '../model/task-status.ts';
import type { RunEvent } from '../ports/run-log.ts';
import { SHIFT_RESUMED_EVENT } from './budget.ts';
import { nightTimes } from './night-times.ts';
import { outagesIn, shortName, type Outage } from './night-troubles.ts';
import { scoutRounds } from './scout-round.ts';

export interface IssueSpan {
  readonly key: string;
  /** The class or file of the issue. */
  readonly name: string;
  readonly status: TaskStatus;
  readonly pullRequest: number | undefined;
  /** ISO dates: its first step and its last. */
  readonly from: string;
  readonly to: string;
}

/** The night on a line of time. Every date is an ISO date. */
export interface NightTimeline {
  readonly from: string;
  readonly to: string;
  readonly rounds: readonly { readonly at: string; readonly isLost: boolean }[];
  /** In the order in which the crew began them. */
  readonly issues: readonly IssueSpan[];
  /** Issues that were queued, but that nobody began. */
  readonly notStarted: number;
  readonly outages: readonly Outage[];
  readonly restarts: readonly string[];
}

/** Undefined for a night in which no shift ran. */
export function nightTimeline(
  tasks: readonly FixTaskState[],
  events: readonly RunEvent[],
): NightTimeline | undefined {
  const times = nightTimes(events);
  if (times === undefined) {
    return undefined;
  }
  const issues = tasks.flatMap((task) => spanOf(task, events));
  return Object.freeze({
    from: times.startedAt,
    to: times.endedAt,
    rounds: scoutRounds(events).map(({ startedAt, isFinished }) => ({
      at: startedAt,
      isLost: !isFinished,
    })),
    issues: issues.toSorted((left, right) => Date.parse(left.from) - Date.parse(right.from)),
    notStarted: tasks.length - issues.length,
    outages: outagesIn(events),
    restarts: events.filter(({ event }) => event === SHIFT_RESUMED_EVENT).map(({ ts }) => ts),
  });
}

/** Waiting in the queue is no work, so the span begins with the step after it. */
function spanOf(task: FixTaskState, events: readonly RunEvent[]): readonly IssueSpan[] {
  const { issue, status, pullRequestNumber: pullRequest } = task;
  const own = events.filter(
    ({ taskKey, event }) => taskKey === issue.key && event !== 'task.queued',
  );
  const [first] = own;
  const { key, component } = issue;
  return first === undefined
    ? []
    : [
        {
          ...{ key, name: shortName(component), status, pullRequest },
          from: first.ts,
          to: own.at(-1)?.ts ?? first.ts,
        },
      ];
}
