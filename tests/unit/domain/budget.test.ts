import { describe, expect, it } from 'vitest';

import {
  COST_CAP_REACHED_EVENT,
  SHIFT_RESUMED_EVENT,
  SPEND_EVENT,
  SPEND_UNKNOWN_EVENT,
  isBudgetReached,
  nightSpend,
  recoveredCrashes,
} from '../../../src/domain/policies/budget.ts';
import type { RunEvent } from '../../../src/domain/ports/run-log.ts';

function logged(event: string, data: Record<string, unknown> = {}): RunEvent {
  return { ts: '2026-01-01T22:00:00.000Z', level: 'info', event, data };
}

const NOTHING = { estimatedUsd: 0, coveredUsd: 0, billableUsd: 0 };

describe('nightSpend', () => {
  it('adds up every spend event, and bills what no subscription covers', () => {
    const events = [
      logged(SPEND_EVENT, { id: 'fix-1', usd: 0.25, coveredUsd: 0.25 }),
      logged('fix.started'),
      logged(SPEND_EVENT, { id: 'fix-2', usd: 0.5, coveredUsd: 0.125 }),
      logged(SPEND_EVENT, { id: 'agent-1', usd: 1, coveredUsd: 0 }),
    ];

    expect(nightSpend(events)).toEqual({
      estimatedUsd: 1.75,
      coveredUsd: 0.375,
      billableUsd: 1.375,
    });
  });

  it.each([
    ['missing', undefined],
    ['text', '1'],
    ['negative', -1],
    ['NaN', Number.NaN],
    ['infinite', Number.POSITIVE_INFINITY],
  ])('bills the whole amount when the covered part is %s', (_what, coveredUsd) => {
    const spend = nightSpend([logged(SPEND_EVENT, { id: 'a', usd: 1, coveredUsd })]);

    expect(spend).toEqual({ estimatedUsd: 1, coveredUsd: 0, billableUsd: 1 });
  });

  it('never covers more than the amount itself', () => {
    const events = [
      logged(SPEND_EVENT, { id: 'a', usd: 1, coveredUsd: 5 }),
      logged(SPEND_EVENT, { id: 'b', usd: 2, coveredUsd: 0 }),
    ];

    expect(nightSpend(events)).toEqual({ estimatedUsd: 3, coveredUsd: 1, billableUsd: 2 });
  });

  it('bills exactly nothing for many fully covered runs', () => {
    const events = Array.from({ length: 50 }, (_item, n) =>
      logged(SPEND_EVENT, { id: String(n), usd: 0.1 * n, coveredUsd: 0.1 * n }),
    );

    expect(nightSpend(events).billableUsd).toBe(0);
  });

  it('counts a replayed spend event once', () => {
    const events = [
      logged(SPEND_EVENT, { id: 'fix-1', usd: 0.25 }),
      logged(SPEND_EVENT, { id: 'fix-1', usd: 0.25 }),
    ];

    expect(nightSpend(events).billableUsd).toBe(0.25);
  });

  it.each([
    ['no id', { usd: 1 }],
    ['a numeric id', { id: 7, usd: 1 }],
    ['a text amount', { id: 'a', usd: '1' }],
    ['a negative amount', { id: 'a', usd: -1 }],
    ['an infinite amount', { id: 'a', usd: Number.POSITIVE_INFINITY }],
    ['NaN', { id: 'a', usd: Number.NaN }],
  ])('ignores an entry with %s', (_label, data) => {
    expect(nightSpend([logged(SPEND_EVENT, data)])).toEqual(NOTHING);
  });

  it('counts a run of unknown cost at what it was charged, and shows it by itself', () => {
    const events = [
      logged(SPEND_EVENT, { id: 'a', usd: 1, coveredUsd: 1 }),
      logged(SPEND_UNKNOWN_EVENT, { id: 'b', usd: 0.25, coveredUsd: 0 }),
      logged(SPEND_UNKNOWN_EVENT, { id: 'c', usd: 0.25, coveredUsd: 0.25 }),
      logged(SPEND_UNKNOWN_EVENT, { id: 'c', usd: 0.25, coveredUsd: 0.25 }),
    ];

    expect(nightSpend(events)).toEqual({
      estimatedUsd: 1.5,
      coveredUsd: 1.25,
      billableUsd: 0.25,
      unknown: { runs: 2, usd: 0.5 },
    });
  });

  it('ignores a run of unknown cost from before it was charged', () => {
    expect(nightSpend([logged(SPEND_UNKNOWN_EVENT, { attempt: 1 })])).toEqual(NOTHING);
  });

  it('is zero for an empty log', () => {
    expect(nightSpend([])).toEqual(NOTHING);
  });
});

describe('isBudgetReached', () => {
  it.each([
    [1.99, 2, false],
    [2, 2, true],
    [2.01, 2, true],
  ])('billed %d of %d: %s', (billableUsd, max, reached) => {
    const spend = { estimatedUsd: 100, coveredUsd: 100 - billableUsd, billableUsd };

    expect(isBudgetReached(spend, max)).toBe(reached);
  });

  it('is reached once the cap stopped a run, until a person raises the budget', () => {
    const spend = nightSpend([
      logged(SPEND_EVENT, { id: 'a', usd: 1.9 }),
      logged(COST_CAP_REACHED_EVENT, { maxRunUsd: 2 }),
    ]);

    expect(isBudgetReached(spend, 2)).toBe(true);
    expect(isBudgetReached(spend, 3)).toBe(false);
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
