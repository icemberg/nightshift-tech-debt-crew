import { describe, expect, it } from 'vitest';

import { IllegalTransitionError } from '../../../src/domain/errors.ts';
import {
  TASK_STATUSES,
  TERMINAL_STATUSES,
  type TaskStatus,
} from '../../../src/domain/model/task-status.ts';
import {
  TASK_EVENT_TYPES,
  TRANSITION_TABLE,
  nextStatus,
  type TaskEventType,
} from '../../../src/domain/policies/task-state-machine.ts';

function stateIn(status: TaskStatus, attemptsUsed = 0) {
  return { taskKey: 'AX-1', status, attemptsUsed, maxAttempts: 2 };
}

const LEGAL = TRANSITION_TABLE.map((rule) => [rule.from, rule.event, rule.to] as const);

const ILLEGAL = TASK_STATUSES.flatMap((status) =>
  TASK_EVENT_TYPES.filter(
    (event) => !TRANSITION_TABLE.some((rule) => rule.from === status && rule.event === event),
  ).map((event): [TaskStatus, TaskEventType] => [status, event]),
);

describe('TaskStateMachine', () => {
  it.each(LEGAL)('moves %s on %s to %s', (from, event, to) => {
    expect(nextStatus(stateIn(from), event)).toBe(to);
  });

  it.each(ILLEGAL)('refuses %s on %s', (from, event) => {
    expect(() => nextStatus(stateIn(from), event)).toThrow(IllegalTransitionError);
  });

  it('explains a refusal in the error context', () => {
    let caught: unknown;
    try {
      nextStatus(stateIn('QUEUED'), 'merged');
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(IllegalTransitionError);
    expect((caught as IllegalTransitionError).context).toEqual({
      taskKey: 'AX-1',
      from: 'QUEUED',
      event: 'merged',
      reason: 'not in the transition table',
    });
  });

  it.each(['start_fix', 'retry'] as const)('refuses %s once every attempt is used', (event) => {
    const from = event === 'start_fix' ? 'QUEUED' : 'RETRYABLE';

    expect(() => nextStatus(stateIn(from, 2), event)).toThrow(/no attempts left/);
  });

  it('allows start_fix while attempts remain', () => {
    expect(nextStatus(stateIn('QUEUED', 1), 'start_fix')).toBe('FIXING');
  });

  it('still allows escalate once every attempt is used', () => {
    expect(nextStatus(stateIn('RETRYABLE', 2), 'escalate')).toBe('NEEDS_HUMAN');
  });

  it('allows escalate from READY, for a merge that fails', () => {
    expect(nextStatus(stateIn('READY'), 'escalate')).toBe('NEEDS_HUMAN');
  });

  it.each(TERMINAL_STATUSES)('has no transition out of terminal %s', (status) => {
    expect(TRANSITION_TABLE.filter((rule) => rule.from === status)).toEqual([]);
  });

  it('lists each (status, event) pair at most once', () => {
    const pairs = TRANSITION_TABLE.map((rule) => `${rule.from} ${rule.event}`);

    expect(new Set(pairs).size).toBe(pairs.length);
  });
});
