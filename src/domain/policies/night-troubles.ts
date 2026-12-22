import type { FixTaskState } from '../model/fix-task.ts';
import type { RunEvent } from '../ports/run-log.ts';
import { SHIFT_RESUMED_EVENT } from './budget.ts';
import { lastSignOfLife } from './night-times.ts';
import { scoutRounds } from './scout-round.ts';
import { waitsIn, type Wait } from './waiting-time.ts';

/** Logged when too many steps in a row failed for reasons outside the crew. */
export const CIRCUIT_OPENED_EVENT = 'shift.circuit_opened';
/** Logged when a task keeps its status because nobody can go on with it tonight. */
export const TASK_PARKED_EVENT = 'task.parked';

export interface Outage {
  /** ISO dates, as everywhere in this file. */
  readonly from: string;
  readonly to: string;
  readonly services: readonly string[];
}

export interface AffectedIssue {
  readonly key: string;
  /** The class or file of the issue. */
  readonly name: string;
}

/** What went wrong in a night, whatever came of it. Read from the ledger and the log, never from a model. */
export interface NightTroubles {
  readonly lostRounds: readonly { readonly at: string; readonly why: string }[];
  readonly outages: readonly Outage[];
  readonly rateLimits: readonly {
    readonly service: string;
    readonly waits: number;
    readonly waitedMs: number;
  }[];
  /** One entry per attempt that failed or broke a rule, also when a later one held. */
  readonly failedAttempts: readonly AffectedIssue[];
  /** When the shift went on after a crash. */
  readonly restarts: readonly string[];
  /** Issues the crew could not finish, for a reason that says nothing about the issue. */
  readonly unfinished: readonly AffectedIssue[];
  readonly isBreakerOpen: boolean;
}

const FAILED: ReadonlySet<string> = new Set(['FAILED', 'REJECTED']);
const DONE: ReadonlySet<string> = new Set(['READY', 'MERGED']);

export function nightTroubles(
  tasks: readonly FixTaskState[],
  events: readonly RunEvent[],
): NightTroubles {
  const timesOf = (name: string): readonly string[] =>
    events.filter(({ event }) => event === name).map(({ ts }) => ts);
  return Object.freeze({
    lostRounds: scoutRounds(events)
      .filter(({ isFinished }) => !isFinished)
      .map(({ startedAt, failure }) => ({ at: startedAt, why: whyLost(failure) })),
    outages: outagesIn(events),
    rateLimits: rateLimitsIn(waitsIn(events)),
    failedAttempts: tasks.flatMap((task) =>
      task.attempts.filter(({ outcome }) => FAILED.has(outcome)).map(() => affected(task)),
    ),
    restarts: timesOf(SHIFT_RESUMED_EVENT),
    unfinished: unfinishedIn(tasks, events).map(affected),
    isBreakerOpen: timesOf(CIRCUIT_OPENED_EVENT).length > 0,
  });
}

/** `WeekTest` for a Java class, `package.html` for any other file. */
export function shortName(component: string): string {
  return (component.split('/').at(-1) ?? '').replace(/\.java$/, '');
}

function affected({ issue }: FixTaskState): AffectedIssue {
  return { key: issue.key, name: shortName(issue.component) };
}

/** One that never ended lasts until the last sign of life. */
export function outagesIn(events: readonly RunEvent[]): readonly Outage[] {
  const iso = (ms: number): string => new Date(ms).toISOString();
  return waitsIn(events)
    .filter(({ kind }) => kind === 'OUTAGE')
    .map(({ from, to, services }) => {
      const end = to === undefined ? lastSignOfLife(events)?.ts : iso(to);
      return { from: iso(from), to: end ?? iso(from), services };
    });
}

function rateLimitsIn(waits: readonly Wait[]): NightTroubles['rateLimits'] {
  const limits = waits.filter(({ kind }) => kind === 'RATE_LIMIT');
  const serviceOf = ({ services }: Wait): string => services.at(0) ?? 'a service';
  return [...new Set(limits.map(serviceOf))].map((service) => {
    const own = limits.filter((wait) => serviceOf(wait) === service);
    const waitedMs = own.reduce((sum, { from, to = from }) => sum + to - from, 0);
    return { service, waits: own.length, waitedMs };
  });
}

function unfinishedIn(
  tasks: readonly FixTaskState[],
  events: readonly RunEvent[],
): readonly FixTaskState[] {
  const parked = new Set(
    events.filter(({ event }) => event === TASK_PARKED_EVENT).map(({ taskKey }) => taskKey),
  );
  return tasks.filter(({ issue, status, handOverCause }) =>
    status === 'NEEDS_HUMAN'
      ? handOverCause === 'crew' || handOverCause === 'outage'
      : parked.has(issue.key) && !DONE.has(status),
  );
}

const REASONS: ReadonlyMap<string, string> = new Map([
  ['HTTP_NETWORK', 'the network failed'],
  ['HTTP_TIMEOUT', 'a request timed out'],
]);

function whyLost(failure: RunEvent['data'] | undefined): string {
  const code = failure?.code;
  if (typeof code !== 'string') {
    return 'it was cut short';
  }
  if (/^HTTP_5\d\d$/.test(code)) {
    return `a server failed (${code})`;
  }
  const reason = fieldOf(fieldOf(failure?.error, 'context'), 'reason');
  const detail = typeof reason === 'string' && /^[A-Z_]+$/.test(reason) ? ` (${reason})` : '';
  return `${REASONS.get(code) ?? code}${detail}`;
}

function fieldOf(value: unknown, name: string): unknown {
  return typeof value === 'object' && value !== null
    ? new Map<string, unknown>(Object.entries(value)).get(name)
    : undefined;
}
