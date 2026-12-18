import { describe, expect, it } from 'vitest';

import { gateResultForCommit, isSameCommit } from '../../../src/domain/policies/gate-result.ts';

const SHA = 'abcdef0123456789abcdef0123456789abcdef01';
const CONDITIONS = [{ metric: 'new_coverage', actual: '50.0', threshold: '80' }];

describe('gateResultForCommit', () => {
  it.each(['PASSED', 'FAILED'] as const)('gives the matching commit its own %s', (status) => {
    const result = gateResultForCommit(SHA, { sha: SHA, status, failedConditions: CONDITIONS });

    expect(result).toEqual({ status, analyzedSha: SHA, failedConditions: CONDITIONS });
  });

  it('matches a SHA written in a different case', () => {
    const result = gateResultForCommit(SHA.toUpperCase(), {
      sha: SHA,
      status: 'PASSED',
      failedConditions: [],
    });

    expect(result.status).toBe('PASSED');
  });

  it('matches a full SHA-256 object name', () => {
    const sha256 = 'c'.repeat(64);

    const result = gateResultForCommit(sha256, {
      sha: sha256,
      status: 'FAILED',
      failedConditions: [],
    });

    expect(result.status).toBe('FAILED');
  });

  it('returns a frozen result with a frozen copy of the conditions', () => {
    const conditions = [...CONDITIONS];
    const result = gateResultForCommit(SHA, {
      sha: SHA,
      status: 'FAILED',
      failedConditions: conditions,
    });

    conditions.push({ metric: 'new_bugs', actual: '1', threshold: '0' });

    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.failedConditions)).toBe(true);
    expect(result.failedConditions).toHaveLength(1);
  });
});

describe('isSameCommit', () => {
  it.each([
    ['a 40-char name that is not hex', 'g'.repeat(40)],
    ['a 41-char name', 'a'.repeat(41)],
    ['an empty string', ''],
  ])('rejects %s even when both sides are equal', (_case, sha) => {
    expect(isSameCommit(sha, sha)).toBe(false);
  });
});
