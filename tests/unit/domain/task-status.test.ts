import { describe, expect, it } from 'vitest';

import {
  SETTLED_STATUSES,
  TASK_STATUSES,
  TERMINAL_STATUSES,
  isSettled,
} from '../../../src/domain/model/task-status.ts';

describe('isSettled', () => {
  it.each(['READY', 'MERGED', 'NEEDS_HUMAN', 'SKIPPED'] as const)('is true for %s', (status) => {
    expect(isSettled(status)).toBe(true);
  });

  it.each(['QUEUED', 'FIXING', 'FIXED', 'AWAITING_GATE', 'RETRYABLE'] as const)(
    'is false for %s',
    (status) => {
      expect(isSettled(status)).toBe(false);
    },
  );

  it('counts READY as settled but not terminal', () => {
    expect(SETTLED_STATUSES).toContain('READY');
    expect(TERMINAL_STATUSES).not.toContain('READY');
  });

  it('counts every terminal status as settled', () => {
    expect(SETTLED_STATUSES).toEqual(expect.arrayContaining([...TERMINAL_STATUSES]));
  });

  it('covers every status in one of the two lists above', () => {
    const unsettled = TASK_STATUSES.filter((status) => !isSettled(status));

    expect(unsettled).toEqual(['QUEUED', 'FIXING', 'FIXED', 'AWAITING_GATE', 'RETRYABLE']);
  });
});
