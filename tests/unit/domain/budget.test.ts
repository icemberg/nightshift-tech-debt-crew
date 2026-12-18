import { describe, expect, it } from 'vitest';

import {
  SHIFT_RESUMED_EVENT,
  SPEND_EVENT,
  isBudgetReached,
  recoveredCrashes,
  spentUsd,
} from '../../../src/domain/policies/budget.ts';
import type { RunEvent } from '../../../src/domain/ports/run-log.ts';

function logged(event: string, data: Record<string, unknown> = {}): RunEvent {
  return { ts: '2026-01-01T22:00:00.000Z', level: 'info', event, data };
}

describe('spentUsd', () => {
  it('adds the amount of every spend event', () => {
    const events = [
      logged(SPEND_EVENT, { id: 'fix-1', usd: 0.25 }),
      logged('fix.started'),
      logged(SPEND_EVENT, { id: 'fix-2', usd: 0.5 }),
    ];

    expect(spentUsd(events)).toBe(0.75);
  });

  it('counts a replayed spend event once', () => {
    const events = [
      logged(SPEND_EVENT, { id: 'fix-1', usd: 0.25 }),
      logged(SPEND_EVENT, { id: 'fix-1', usd: 0.25 }),
    ];

    expect(spentUsd(events)).toBe(0.25);
  });

  it.each([
    ['no id', { usd: 1 }],
    ['a numeric id', { id: 7, usd: 1 }],
    ['a text amount', { id: 'a', usd: '1' }],
    ['a negative amount', { id: 'a', usd: -1 }],
    ['an infinite amount', { id: 'a', usd: Number.POSITIVE_INFINITY }],
    ['NaN', { id: 'a', usd: Number.NaN }],
  ])('ignores an entry with %s', (_label, data) => {
    expect(spentUsd([logged(SPEND_EVENT, data)])).toBe(0);
  });

  it('is zero for an empty log', () => {
    expect(spentUsd([])).toBe(0);
  });
});

describe('isBudgetReached', () => {
  it.each([
    [1.99, 2, false],
    [2, 2, true],
    [2.01, 2, true],
  ])('spent %d of %d: %s', (spent, max, reached) => {
    expect(isBudgetReached(spent, max)).toBe(reached);
  });
});

describe('recoveredCrashes', () => {
  it('counts the shift.resumed events', () => {
    const events = [
      logged(SHIFT_RESUMED_EVENT),
      logged('fix.started'),
      logged(SHIFT_RESUMED_EVENT),
    ];

    expect(recoveredCrashes(events)).toBe(2);
  });
});
