import { describe, expect, it } from 'vitest';

import {
  FIXER_SPEND_SOURCE,
  isFixerCovered,
  remainingCapUsd,
  unknownCharge,
} from '../../../src/domain/policies/fixer-cost.ts';
import type { RunEvent } from '../../../src/domain/ports/run-log.ts';

function spent(data: Record<string, unknown>): RunEvent {
  return { ts: '2026-01-01T22:00:00.000Z', level: 'info', event: 'spend.recorded', data };
}

const COVERED = spent({ id: 'a', usd: 0.1, coveredUsd: 0.1, source: FIXER_SPEND_SOURCE });
const PARTLY = spent({ id: 'b', usd: 0.1, coveredUsd: 0.05, source: FIXER_SPEND_SOURCE });

/** Charged as covered itself, since the run before it was. */
const UNKNOWN: RunEvent = {
  ...spent({ id: 'u', usd: 0.25, coveredUsd: 0.25 }),
  event: 'spend.unknown',
};

describe('isFixerCovered', () => {
  it.each([
    ['no run has a price yet', [], false],
    ['the last run was fully covered', [PARTLY, COVERED], true],
    ['the last run was partly covered', [COVERED, PARTLY], false],
    ['the last run did not say what it cost', [COVERED, UNKNOWN], false],
    ['a covered run came after one that did not say', [COVERED, UNKNOWN, COVERED], true],
    [
      'a model call of an agent came after it',
      [COVERED, spent({ id: 'c', usd: 0.1, coveredUsd: 0 })],
      true,
    ],
    [
      'only a run that cost nothing is known',
      [spent({ id: 'd', usd: 0, coveredUsd: 0, source: FIXER_SPEND_SOURCE })],
      false,
    ],
    [
      'its covered part cannot be read',
      [spent({ id: 'e', usd: 0.1, source: FIXER_SPEND_SOURCE })],
      false,
    ],
  ])('when %s', (_what, events, expected) => {
    expect(isFixerCovered(events)).toBe(expected);
  });
});

describe('unknownCharge', () => {
  it.each([
    ['nothing is known, after a covered run', undefined, true, { usd: 0.25, coveredUsd: 0.25 }],
    ['nothing is known, with no such evidence', undefined, false, { usd: 0.25, coveredUsd: 0 }],
    [
      'a covered part is known: only the rest is added',
      { usd: 0.125, coveredUsd: 0.125 },
      true,
      { usd: 0.125, coveredUsd: 0.125 },
    ],
    [
      'the known part was not covered itself',
      { usd: 0.125, coveredUsd: 0 },
      true,
      { usd: 0.125, coveredUsd: 0 },
    ],
    [
      'more than the worst case is known',
      { usd: 1, coveredUsd: 1 },
      true,
      { usd: 0, coveredUsd: 0 },
    ],
  ])('when %s', (_what, known, wasCovered, expected) => {
    expect(unknownCharge(0.25, known, wasCovered)).toEqual(expected);
  });
});

describe('remainingCapUsd', () => {
  it.each([
    [2, 0, '2.000000'],
    [2, 0.0682, '1.931800'],
    [1, 0.333_333_39, '0.666666'],
    [2, 2, '0.000001'],
    [2, 5, '0.000001'],
  ])('of %d with %d billed is %s: never more than is left, and never 0', (max, billed, cap) => {
    expect(remainingCapUsd(max, billed)).toBe(cap);
  });
});
