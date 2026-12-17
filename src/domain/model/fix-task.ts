import { IssueRejectedError } from '../errors.ts';
import { nextStatus, type TaskEvent, type TaskEventType } from '../policies/task-state-machine.ts';
import { startAttempt, type Attempt, type AttemptOutcome } from './attempt.ts';
import type { SonarIssue } from './sonar-issue.ts';
import type { TaskStatus } from './task-status.ts';

// Issue keys become part of a git branch name, so only a safe character set is accepted.
const SAFE_ISSUE_KEY = /^[\w-]+$/;

export const BRANCH_PREFIX = 'nightshift/';

/** How each event finishes the attempt in progress. Events not listed leave it running. */
const OUTCOME_AFTER: ReadonlyMap<TaskEventType, AttemptOutcome> = new Map<
  TaskEventType,
  AttemptOutcome
>([
  ['fix_failed', 'FAILED'],
  ['tests_failed', 'FAILED'],
  ['gate_failed', 'FAILED'],
  ['limits_exceeded', 'REJECTED'],
  ['gate_passed', 'SUCCEEDED'],
  ['gate_timed_out', 'ESCALATED'],
  ['escalate', 'ESCALATED'],
]);

export interface FixTaskState {
  readonly issue: SonarIssue;
  readonly status: TaskStatus;
  readonly attempts: readonly Attempt[];
  readonly branch: string;
  readonly pullRequestUrl?: string | undefined;
  /** The latest feedback or reason any event gave, for the report and the next attempt. */
  readonly lastFeedback?: string | undefined;
  readonly updatedAt: string;
  readonly maxAttempts: number;
}

export interface QueueOptions {
  readonly maxAttempts: number;
  readonly now: Date;
}

/**
 * The unit of work (ARCHITECTURE.md §5.1), identified by its issue key. Immutable: `transition`
 * returns a new task, and only TaskStateMachine decides the next status.
 */
export class FixTask implements FixTaskState {
  public readonly issue: SonarIssue;
  public readonly status: TaskStatus;
  public readonly attempts: readonly Attempt[];
  public readonly branch: string;
  public readonly pullRequestUrl: string | undefined;
  public readonly lastFeedback: string | undefined;
  public readonly updatedAt: string;
  public readonly maxAttempts: number;

  private constructor(state: FixTaskState) {
    this.issue = state.issue;
    this.status = state.status;
    this.attempts = state.attempts;
    this.branch = state.branch;
    this.pullRequestUrl = state.pullRequestUrl;
    this.lastFeedback = state.lastFeedback;
    this.updatedAt = state.updatedAt;
    this.maxAttempts = state.maxAttempts;
    Object.freeze(this);
  }

  public get key(): string {
    return this.issue.key;
  }

  /**
   * A new QUEUED task on branch `nightshift/<issue key>`.
   *
   * @throws IssueRejectedError when the key is not safe to use in a branch name.
   */
  public static queue(issue: SonarIssue, options: QueueOptions): FixTask {
    if (!SAFE_ISSUE_KEY.test(issue.key)) {
      throw new IssueRejectedError(
        'Issue key must contain only letters, digits, "-" and "_" to be used in a branch name.',
      );
    }
    return new FixTask({
      issue: Object.freeze({ ...issue }),
      status: 'QUEUED',
      attempts: Object.freeze([]),
      branch: `${BRANCH_PREFIX}${issue.key}`,
      updatedAt: options.now.toISOString(),
      maxAttempts: options.maxAttempts,
    });
  }

  /**
   * The task after this event.
   *
   * @throws IllegalTransitionError when the event is not allowed from the current status.
   */
  public transition(event: TaskEvent, now: Date): FixTask {
    const status = nextStatus(
      {
        taskKey: this.key,
        status: this.status,
        attemptsUsed: this.attempts.length,
        maxAttempts: this.maxAttempts,
      },
      event.type,
    );
    return new FixTask({
      issue: this.issue,
      status,
      attempts: updatedAttempts(this.attempts, event, now),
      branch: this.branch,
      pullRequestUrl: event.type === 'pr_opened' ? event.pullRequestUrl : this.pullRequestUrl,
      lastFeedback: feedbackOf(event) ?? this.lastFeedback,
      updatedAt: now.toISOString(),
      maxAttempts: this.maxAttempts,
    });
  }
}

function feedbackOf(event: TaskEvent): string | undefined {
  if ('feedback' in event) {
    return event.feedback;
  }
  return 'reason' in event ? event.reason : undefined;
}

function updatedAttempts(
  attempts: readonly Attempt[],
  event: TaskEvent,
  now: Date,
): readonly Attempt[] {
  if (event.type === 'start_fix') {
    return Object.freeze([...attempts, startAttempt(attempts.length + 1, now)]);
  }
  const current = attempts.at(-1);
  if (current?.outcome !== 'IN_PROGRESS') {
    return attempts;
  }
  return Object.freeze([...attempts.slice(0, -1), updatedAttempt(current, event)]);
}

function updatedAttempt(attempt: Attempt, event: TaskEvent): Attempt {
  return Object.freeze({
    ...attempt,
    outcome: OUTCOME_AFTER.get(event.type) ?? attempt.outcome,
    feedback: feedbackOf(event) ?? attempt.feedback,
    changedFiles:
      event.type === 'fix_committed'
        ? Object.freeze([...event.changedFiles])
        : attempt.changedFiles,
  });
}
