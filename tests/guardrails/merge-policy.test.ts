import { describe, expect, it } from 'vitest';

import type { GateStatus } from '../../src/domain/policies/gate-result.ts';
import { mayMerge } from '../../src/domain/policies/merge-policy.ts';

describe('mayMerge refuses unless the gate PASSED, the tests passed and AUTO_MERGE is on', () => {
  it.each<[string, GateStatus, boolean, boolean]>([
    ['the gate is PENDING', 'PENDING', true, true],
    ['the gate FAILED', 'FAILED', true, true],
    ['the tests failed', 'PASSED', false, true],
    ['auto-merge is off', 'PASSED', true, false],
    ['nothing holds', 'FAILED', false, false],
  ])('refuses when %s', (_label, gate, testsPassed, autoMerge) => {
    expect(mayMerge({ gate, testsPassed, autoMerge })).toBe(false);
  });
});
