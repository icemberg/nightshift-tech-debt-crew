import { describe, expect, it } from 'vitest';

import { summarizeNight } from '../../../src/domain/model/night-summary.ts';
import { NOW, taskIn } from '../../support/domain.ts';

const SPEND = { estimatedUsd: 3.25, coveredUsd: 3, billableUsd: 0.25 };
const EXTRAS = { recoveredCrashes: 1, spend: SPEND };

describe('summarizeNight', () => {
  it('counts every status, zeros included', () => {
    const summary = summarizeNight([taskIn('READY'), taskIn('READY'), taskIn('SKIPPED')], EXTRAS);

    expect(summary.countsByStatus).toEqual({
      QUEUED: 0,
      FIXING: 0,
      FIXED: 0,
      AWAITING_GATE: 0,
      READY: 2,
      MERGED: 0,
      RETRYABLE: 0,
      NEEDS_HUMAN: 0,
      SKIPPED: 1,
    });
    expect(summary.totalTasks).toBe(3);
  });

  it('lists the tasks that need a human, with their reason', () => {
    const escalated = taskIn('READY').transition({ type: 'escalate', reason: 'conflict' }, NOW);

    expect(summarizeNight([escalated, taskIn('READY')], EXTRAS).needsHuman).toEqual([
      { key: 'AX-1', reason: 'conflict' },
    ]);
  });

  it('carries the recovered crashes and spend', () => {
    const summary = summarizeNight([], EXTRAS);

    expect(summary.recoveredCrashes).toBe(1);
    expect(summary.spend).toEqual(SPEND);
    expect(summary.totalTasks).toBe(0);
  });

  it('is frozen', () => {
    const summary = summarizeNight([taskIn('NEEDS_HUMAN')], EXTRAS);

    expect(Object.isFrozen(summary)).toBe(true);
    expect(Object.isFrozen(summary.countsByStatus)).toBe(true);
    expect(Object.isFrozen(summary.needsHuman)).toBe(true);
  });
});
