import { describe, expect, it } from 'vitest';

import { TASK_STATUSES } from '../../../src/domain/model/task-status.ts';
import { mayHandBack, nextStepOf } from '../../../src/domain/policies/next-step.ts';
import { drive, taskIn } from '../../support/domain.ts';

describe('nextStepOf', () => {
  it('gives every status its step, and none to a task the crew is done with', () => {
    expect(TASK_STATUSES.map((status) => [status, nextStepOf(status)])).toEqual([
      ['QUEUED', 'FIX'],
      ['FIXING', 'FIX'],
      ['FIXED', 'VERIFY'],
      ['AWAITING_GATE', 'VERIFY'],
      ['READY', undefined],
      ['MERGED', undefined],
      ['RETRYABLE', 'VERIFY'],
      ['NEEDS_HUMAN', undefined],
      ['SKIPPED', undefined],
    ]);
  });
});

describe('mayHandBack', () => {
  it('allows one handoff back after the first failed attempt', () => {
    expect(mayHandBack(taskIn('RETRYABLE', 5))).toBe(true);
  });

  it('refuses a second one, however many attempts are left', () => {
    const twice = drive(taskIn('RETRYABLE', 5), ['retry', 'start_fix', 'fix_failed']);

    expect(twice.status).toBe('RETRYABLE');
    expect(mayHandBack(twice)).toBe(false);
  });

  it.each(TASK_STATUSES.filter((status) => status !== 'RETRYABLE'))(
    'refuses it from %s',
    (status) => {
      expect(mayHandBack(taskIn(status))).toBe(false);
    },
  );
});
