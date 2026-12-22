import type { FixDescription } from '../../src/domain/model/fix-description.ts';
import { FixTask, type FixTaskState } from '../../src/domain/model/fix-task.ts';
import type { SonarIssue } from '../../src/domain/model/sonar-issue.ts';
import type { TaskStatus } from '../../src/domain/model/task-status.ts';
import type { TaskEvent, TaskEventType } from '../../src/domain/policies/task-state-machine.ts';

export const NOW = new Date('2026-01-01T22:00:00.000Z');
export const LATER = new Date('2026-01-01T22:30:00.000Z');

/** A full 40-hex commit id. */
export const A_COMMIT = 'c0ffee'.padEnd(40, '0');

/** What the Fixer says about a fix of anIssue. */
export const A_DESCRIPTION = Object.freeze({
  change: 'add a private constructor',
  risk: 'Anyone could make an instance that serves no purpose.',
  summary: 'App only has static methods, so its constructor is private now.',
}) satisfies FixDescription;

/** A safe, ordinary code smell; tests override only the fields they are about. */
export function anIssue(overrides: Partial<SonarIssue> = {}): SonarIssue {
  return {
    key: 'AX-1',
    rule: 'java:S1118',
    type: 'CODE_SMELL',
    severity: 'MINOR',
    component: 'src/main/java/App.java',
    line: 10,
    message: 'Add a private constructor to hide the implicit public one.',
    effortMinutes: 5,
    hasSecurityImpact: false,
    ...overrides,
  };
}

/** An event of the given type with a typical payload. */
export function eventOf(type: TaskEventType): TaskEvent {
  switch (type) {
    case 'skip':
      return { type, reason: 'skipped by Scout' };
    case 'fix_committed':
      return { type, changedFiles: ['src/main/java/App.java'], commitSha: A_COMMIT };
    case 'fix_described':
      return { type, description: A_DESCRIPTION };
    case 'fix_failed':
    case 'limits_exceeded':
    case 'tests_failed':
    case 'gate_failed':
      return { type, feedback: `feedback for ${type}` };
    case 'pr_opened':
      return {
        type,
        pullRequestUrl: 'https://github.com/icemberg/sample-java/pull/1',
        pullRequestNumber: 1,
      };
    case 'escalate':
      return { type, reason: 'merge conflict' };
    case 'gate_timed_out':
      return { type, reason: 'gate still PENDING' };
    default:
      return { type };
  }
}

/** The task as plain data, the way the ledger stores it. */
export function stateOf(task: FixTaskState): FixTaskState {
  return JSON.parse(JSON.stringify(task)) as FixTaskState;
}

/** Applies the events in order, each at NOW. */
export function drive(task: FixTask, types: readonly TaskEventType[]): FixTask {
  return types.reduce((current, type) => current.transition(eventOf(type), NOW), task);
}

const PATH_TO: ReadonlyMap<TaskStatus, readonly TaskEventType[]> = new Map<
  TaskStatus,
  readonly TaskEventType[]
>([
  ['QUEUED', []],
  ['FIXING', ['start_fix']],
  ['FIXED', ['start_fix', 'fix_committed']],
  ['AWAITING_GATE', ['start_fix', 'fix_committed', 'pr_opened']],
  ['READY', ['start_fix', 'fix_committed', 'pr_opened', 'gate_passed']],
  ['MERGED', ['start_fix', 'fix_committed', 'pr_opened', 'gate_passed', 'merged']],
  ['RETRYABLE', ['start_fix', 'fix_failed']],
  ['NEEDS_HUMAN', ['escalate']],
  ['SKIPPED', ['skip']],
]);

/** A task brought to the given status through legal transitions only. */
export function taskIn(status: TaskStatus, maxAttempts = 2): FixTask {
  const path = PATH_TO.get(status);
  if (path === undefined) {
    throw new Error(`no path to ${status}`);
  }
  return drive(FixTask.queue(anIssue(), { maxAttempts, now: NOW }), path);
}
