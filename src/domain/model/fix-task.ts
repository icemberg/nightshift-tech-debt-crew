import { IssueRejectedError, TaskRecordError } from '../errors.ts';
import { branchFor, isSafeIssueKey } from '../policies/branch-policy.ts';
import { nextStatus, type TaskEvent, type TaskEventType } from '../policies/task-state-machine.ts';
import { startAttempt, type Attempt, type AttemptOutcome } from './attempt.ts';
import type { HandOverCause } from './hand-over-cause.ts';
import type { SonarIssue } from './sonar-issue.ts';
import type { TaskStatus } from './task-status.ts';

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
  /** The Scout's suggestion for the fix: untrusted, and missing when code queued the issue. */
  readonly brief?: string | undefined;
  readonly pullRequestUrl?: string | undefined;
  readonly pullRequestNumber?: number | undefined;
  /** The latest feedback or reason any event gave, for the report and the next attempt. */
  readonly lastFeedback?: string | undefined;
  /** Why the task went to a human. Missing in ledgers from before it was recorded. */
  readonly handOverCause?: HandOverCause | undefined;
  readonly updatedAt: string;
  readonly maxAttempts: number;
}

export interface QueueOptions {
  readonly maxAttempts: number;
  readonly now: Date;
  readonly brief?: string | undefined;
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
  public readonly brief: string | undefined;
  public readonly pullRequestUrl: string | undefined;
  public readonly pullRequestNumber: number | undefined;
  public readonly lastFeedback: string | undefined;
  public readonly handOverCause: HandOverCause | undefined;
  public readonly updatedAt: string;
  public readonly maxAttempts: number;

  private constructor(state: FixTaskState) {
    this.issue = state.issue;
    this.status = state.status;
    this.attempts = state.attempts;
    this.branch = state.branch;
    this.brief = state.brief;
    this.pullRequestUrl = state.pullRequestUrl;
    this.pullRequestNumber = state.pullRequestNumber;
    this.lastFeedback = state.lastFeedback;
    this.handOverCause = state.handOverCause;
    this.updatedAt = state.updatedAt;
    this.maxAttempts = state.maxAttempts;
    Object.freeze(this);
  }

  public get key(): string {
    return this.issue.key;
  }

  /** The attempt in progress or, once it has ended, the last one. */
  public get currentAttempt(): Attempt | undefined {
    return this.attempts.at(-1);
  }

  /**
   * The commit of the current attempt.
   *
   * @throws TaskRecordError when the attempt has not recorded one.
   */
  public get commitSha(): string {
    const sha = this.currentAttempt?.commitSha;
    if (sha === undefined) {
      throw new TaskRecordError(this.key, this.status, 'a commit');
    }
    return sha;
  }

  /**
   * The number of the task's pull request.
   *
   * @throws TaskRecordError when no pull request has been recorded.
   */
  public get pullRequest(): number {
    if (this.pullRequestNumber === undefined) {
      throw new TaskRecordError(this.key, this.status, 'a pull request');
    }
    return this.pullRequestNumber;
  }

  /**
   * A task rebuilt from what the ledger stored, frozen like any other.
   *
   * @throws IssueRejectedError when the key is unsafe or the branch is not the key's own branch.
   */
  public static restore(state: FixTaskState): FixTask {
    if (!isSafeIssueKey(state.issue.key) || state.branch !== branchFor(state.issue.key)) {
      throw new IssueRejectedError('A stored task must use the nightshift branch of its own key.', {
        branch: state.branch,
      });
    }
    return new FixTask({
      ...state,
      issue: Object.freeze({ ...state.issue }),
      attempts: Object.freeze(
        state.attempts.map((attempt) =>
          Object.freeze({ ...attempt, changedFiles: Object.freeze([...attempt.changedFiles]) }),
        ),
      ),
    });
  }

  /**
   * A new QUEUED task on branch `nightshift/<issue key>`.
   *
   * @throws IssueRejectedError when the key is not safe to use in a branch name.
   */
  public static queue(issue: SonarIssue, options: QueueOptions): FixTask {
    if (!isSafeIssueKey(issue.key)) {
      throw new IssueRejectedError(
        'Issue key must contain only letters, digits, "-" and "_" to be used in a branch name.',
      );
    }
    return new FixTask({
      issue: Object.freeze({ ...issue }),
      status: 'QUEUED',
      attempts: Object.freeze([]),
      branch: branchFor(issue.key),
      brief: options.brief,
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
      brief: this.brief,
      pullRequestUrl: event.type === 'pr_opened' ? event.pullRequestUrl : this.pullRequestUrl,
      pullRequestNumber:
        event.type === 'pr_opened' ? event.pullRequestNumber : this.pullRequestNumber,
      lastFeedback: feedbackOf(event) ?? this.lastFeedback,
      handOverCause: causeOf(event) ?? this.handOverCause,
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

function causeOf(event: TaskEvent): HandOverCause | undefined {
  if (event.type === 'escalate') {
    return event.cause ?? 'fix';
  }
  // SonarQube did not finish in time, which is no verdict on the fix.
  return event.type === 'gate_timed_out' ? 'outage' : undefined;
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
  const committed =
    event.type === 'fix_committed'
      ? { changedFiles: Object.freeze([...event.changedFiles]), commitSha: event.commitSha }
      : {};
  const described =
    event.type === 'fix_described' ? { description: Object.freeze({ ...event.description }) } : {};
  return Object.freeze({
    ...attempt,
    outcome: OUTCOME_AFTER.get(event.type) ?? attempt.outcome,
    feedback: feedbackOf(event) ?? attempt.feedback,
    ...committed,
    ...described,
  });
}
