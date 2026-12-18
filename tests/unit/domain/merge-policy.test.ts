import { describe, expect, it } from 'vitest';

import { mayMerge } from '../../../src/domain/policies/merge-policy.ts';

describe('mayMerge', () => {
  it('allows a merge when the gate passed, the tests passed and auto-merge is on', () => {
    expect(mayMerge({ gate: 'PASSED', testsPassed: true, autoMerge: true })).toBe(true);
  });
});
