import { describe, expect, it } from 'vitest';

import {
  IllegalTransitionError,
  IssueRejectedError,
  TaskRecordError,
} from '../../../src/domain/errors.ts';
import { FixTask, type FixTaskState } from '../../../src/domain/model/fix-task.ts';
import {
  A_COMMIT,
  A_DESCRIPTION,
  LATER,
  NOW,
  anIssue,
  drive,
  eventOf,
  stateOf,
  taskIn,
} from '../../support/domain.ts';

describe('FixTask.queue', () => {
  it('creates a QUEUED task on the nightshift branch for its issue', () => {
    const task = FixTask.queue(anIssue({ key: 'AX-1' }), { maxAttempts: 2, now: NOW });

    expect(task.key).toBe('AX-1');
    expect(task.status).toBe('QUEUED');
    expect(task.branch).toBe('nightshift/AX-1');
    expect(task.attempts).toEqual([]);
    expect(task.maxAttempts).toBe(2);
    expect(task.updatedAt).toBe(NOW.toISOString());
    expect(task.pullRequestUrl).toBeUndefined();
  });

  it('keeps the brief through every transition', () => {
    const queued = FixTask.queue(anIssue(), { maxAttempts: 2, now: NOW, brief: 'Try this.' });

    const task = drive(queued, ['start_fix', 'fix_failed', 'retry', 'start_fix']);

    expect(task.brief).toBe('Try this.');
  });

  it('is frozen, with a frozen copy of the issue', () => {
    const issue = anIssue();
    const task = FixTask.queue(issue, { maxAttempts: 2, now: NOW });

    expect(Object.isFrozen(task)).toBe(true);
    expect(Object.isFrozen(task.issue)).toBe(true);
    expect(task.issue).not.toBe(issue);
  });

  it.each(['', 'a/b', '../main', 'a b', 'a..b', 'main;rm', 'ключ', 'a~1', 'refs:heads'])(
    'rejects %j as an issue key',
    (key) => {
      expect(() => FixTask.queue(anIssue({ key }), { maxAttempts: 2, now: NOW })).toThrow(
        IssueRejectedError,
      );
    },
  );
});

describe('FixTask.restore', () => {
  it('rebuilds an equal, frozen task from its stored state', () => {
    const task = taskIn('AWAITING_GATE');

    const restored = FixTask.restore(stateOf(task));

    expect(restored).toEqual(task);
    expect(restored).toBeInstanceOf(FixTask);
    expect(Object.isFrozen(restored)).toBe(true);
    expect(Object.isFrozen(restored.attempts[0])).toBe(true);
    expect(Object.isFrozen(restored.attempts[0]?.changedFiles)).toBe(true);
  });

  it('keeps working through the state machine after a restore', () => {
    const restored = FixTask.restore(stateOf(taskIn('AWAITING_GATE')));

    expect(restored.transition(eventOf('gate_passed'), NOW).status).toBe('READY');
  });

  it.each([
    ['a branch that is not the key', { branch: 'main' }],
    ['an unsafe key', { issue: anIssue({ key: '../x' }), branch: 'nightshift/../x' }],
  ])('refuses a stored task with %s', (_label, change) => {
    const stored: FixTaskState = { ...stateOf(taskIn('QUEUED')), ...change };

    expect(() => FixTask.restore(stored)).toThrow(IssueRejectedError);
  });
});

describe('FixTask records', () => {
  it('has no current attempt before the first fix', () => {
    expect(taskIn('QUEUED').currentAttempt).toBeUndefined();
  });

  it('refuses to name a commit before the attempt has one', () => {
    expect(() => taskIn('FIXING').commitSha).toThrow(TaskRecordError);
  });

  it('refuses to name a pull request before one is opened', () => {
    expect(() => taskIn('FIXED').pullRequest).toThrow(TaskRecordError);
  });
});

describe('FixTask.transition', () => {
  it('returns a new task and leaves the original unchanged', () => {
    const queued = taskIn('QUEUED');
    const fixing = queued.transition(eventOf('start_fix'), LATER);

    expect(queued.status).toBe('QUEUED');
    expect(fixing.status).toBe('FIXING');
    expect(fixing.updatedAt).toBe(LATER.toISOString());
  });

  it('starts attempt 1 on start_fix', () => {
    const task = taskIn('QUEUED').transition(eventOf('start_fix'), LATER);

    expect(task.attempts).toEqual([
      { number: 1, startedAt: LATER.toISOString(), outcome: 'IN_PROGRESS', changedFiles: [] },
    ]);
  });

  it('records the changed files and the commit when the fix is committed', () => {
    const task = taskIn('FIXING').transition(
      { type: 'fix_committed', changedFiles: ['src/A.java', 'src/B.java'], commitSha: A_COMMIT },
      NOW,
    );

    expect(task.attempts.at(-1)?.changedFiles).toEqual(['src/A.java', 'src/B.java']);
    expect(task.attempts.at(-1)?.outcome).toBe('IN_PROGRESS');
    expect(task.commitSha).toBe(A_COMMIT);
  });

  it('records what the Fixer says about the commit, and stays FIXED', () => {
    const fixed = taskIn('FIXED');

    const task = fixed.transition({ type: 'fix_described', description: A_DESCRIPTION }, LATER);

    expect(task.status).toBe('FIXED');
    expect(task.attempts.at(-1)).toEqual({
      ...fixed.attempts.at(-1),
      feedback: undefined,
      description: A_DESCRIPTION,
    });
    expect(FixTask.restore(stateOf(task))).toEqual(task);
  });

  it('records the pull request URL and number', () => {
    const task = taskIn('FIXED').transition(
      { type: 'pr_opened', pullRequestUrl: 'https://github.com/o/r/pull/7', pullRequestNumber: 7 },
      NOW,
    );

    expect(task.pullRequestUrl).toBe('https://github.com/o/r/pull/7');
    expect(task.pullRequest).toBe(7);
  });

  it('records why the gate timed out', () => {
    const task = taskIn('AWAITING_GATE').transition(
      { type: 'gate_timed_out', reason: 'still PENDING after 10 minutes' },
      NOW,
    );

    expect(task.lastFeedback).toBe('still PENDING after 10 minutes');
  });

  it('marks the attempt SUCCEEDED when the gate passes', () => {
    const task = taskIn('READY');

    expect(task.attempts.at(-1)?.outcome).toBe('SUCCEEDED');
    expect(task.pullRequestUrl).toBe('https://github.com/icemberg/sample-java/pull/1');
  });

  it.each([
    ['fix_failed', 'FIXING'],
    ['tests_failed', 'FIXED'],
    ['gate_failed', 'AWAITING_GATE'],
  ] as const)('marks the attempt FAILED with feedback on %s from %s', (type, from) => {
    const task = taskIn(from).transition({ type, feedback: 'NPE in AppTest' }, NOW);

    expect(task.status).toBe('RETRYABLE');
    expect(task.attempts.at(-1)).toMatchObject({ outcome: 'FAILED', feedback: 'NPE in AppTest' });
    expect(task.lastFeedback).toBe('NPE in AppTest');
  });

  it('marks the attempt REJECTED and skips the task when limits are exceeded', () => {
    const task = taskIn('FIXING').transition(
      { type: 'limits_exceeded', feedback: 'touched pom.xml' },
      NOW,
    );

    expect(task.status).toBe('SKIPPED');
    expect(task.attempts.at(-1)?.outcome).toBe('REJECTED');
  });

  it('marks the attempt ESCALATED when the gate times out', () => {
    const task = taskIn('AWAITING_GATE').transition(eventOf('gate_timed_out'), NOW);

    expect(task.status).toBe('NEEDS_HUMAN');
    expect(task.attempts.at(-1)?.outcome).toBe('ESCALATED');
  });

  it('marks the attempt ESCALATED when a fix in progress is escalated', () => {
    const task = taskIn('FIXING').transition({ type: 'escalate', reason: 'model refused' }, NOW);
    const outside = { type: 'escalate', reason: 'x', cause: 'outage' } as const;
    const late = taskIn('AWAITING_GATE').transition({ type: 'gate_timed_out', reason: 'x' }, NOW);

    expect(task.handOverCause).toBe('fix');
    expect(taskIn('FIXING').transition(outside, NOW).handOverCause).toBe('outage');
    expect(late.handOverCause).toBe('outage');
    expect(taskIn('READY').handOverCause).toBeUndefined();

    expect(task.attempts.at(-1)).toMatchObject({ outcome: 'ESCALATED', feedback: 'model refused' });
  });

  it('escalates READY to NEEDS_HUMAN and keeps the last attempt SUCCEEDED', () => {
    const task = taskIn('READY').transition({ type: 'escalate', reason: 'merge conflict' }, NOW);

    expect(task.status).toBe('NEEDS_HUMAN');
    expect(task.lastFeedback).toBe('merge conflict');
    expect(task.attempts.at(-1)?.outcome).toBe('SUCCEEDED');
  });

  it('escalates a QUEUED task with no attempts', () => {
    const task = taskIn('QUEUED').transition({ type: 'escalate', reason: 'stale issue' }, NOW);

    expect(task.status).toBe('NEEDS_HUMAN');
    expect(task.attempts).toEqual([]);
  });

  it('records the skip reason', () => {
    expect(taskIn('SKIPPED').lastFeedback).toBe('skipped by Scout');
  });

  it('numbers the attempt after a retry as 2 and keeps the first one', () => {
    const task = drive(taskIn('RETRYABLE'), ['retry', 'start_fix']);

    expect(task.attempts.map((attempt) => [attempt.number, attempt.outcome])).toEqual([
      [1, 'FAILED'],
      [2, 'IN_PROGRESS'],
    ]);
    expect(task.lastFeedback).toBe('feedback for fix_failed');
  });

  it('refuses a retry once every attempt is used, and escalation still works', () => {
    const exhausted = drive(taskIn('RETRYABLE', 2), ['retry', 'start_fix', 'fix_failed']);

    expect(() => exhausted.transition(eventOf('retry'), NOW)).toThrow(IllegalTransitionError);
    expect(exhausted.transition(eventOf('escalate'), NOW).status).toBe('NEEDS_HUMAN');
  });

  it('refuses an event the table does not allow', () => {
    expect(() => taskIn('QUEUED').transition(eventOf('merged'), NOW)).toThrow(
      IllegalTransitionError,
    );
  });

  it('keeps a finished attempt unchanged on later events', () => {
    const ready = taskIn('READY');
    const merged = ready.transition(eventOf('merged'), NOW);

    expect(merged.status).toBe('MERGED');
    expect(merged.attempts).toBe(ready.attempts);
  });
});
