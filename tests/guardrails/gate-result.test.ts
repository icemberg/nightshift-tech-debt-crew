import { describe, expect, it } from 'vitest';

import { gateResultForCommit } from '../../src/domain/policies/gate-result.ts';

const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);
const CONDITIONS = [{ metric: 'new_coverage', actual: '50.0', threshold: '80' }];

describe('gateResultForCommit never reports a result for another commit', () => {
  it.each(['PASSED', 'FAILED'] as const)('reads an older commit with %s as PENDING', (status) => {
    const result = gateResultForCommit(NEW, { sha: OLD, status, failedConditions: CONDITIONS });

    expect(result).toEqual({ status: 'PENDING', analyzedSha: OLD, failedConditions: [] });
  });

  it('reads an analysis under a short-SHA prefix of the asked commit as PENDING', () => {
    const short = NEW.slice(0, 7);

    const result = gateResultForCommit(NEW, { sha: short, status: 'PASSED', failedConditions: [] });

    expect(result.status).toBe('PENDING');
  });

  it('reads a short asked SHA as PENDING even when it equals the analysed one', () => {
    const short = NEW.slice(0, 7);

    const result = gateResultForCommit(short, {
      sha: short,
      status: 'PASSED',
      failedConditions: [],
    });

    expect(result.status).toBe('PENDING');
  });

  it('reads no analysis as PENDING', () => {
    expect(gateResultForCommit(NEW, undefined)).toEqual({
      status: 'PENDING',
      analyzedSha: undefined,
      failedConditions: [],
    });
  });
});
