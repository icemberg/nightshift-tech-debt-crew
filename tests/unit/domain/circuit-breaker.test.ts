import { describe, expect, it } from 'vitest';

import {
  IssueRejectedError,
  PermanentError,
  RateLimitedError,
  TransientError,
} from '../../../src/domain/errors.ts';
import { CircuitBreaker, countsForBreaker } from '../../../src/domain/policies/circuit-breaker.ts';

describe('countsForBreaker', () => {
  it.each<[string, unknown]>([
    ['a rule of the crew', new IssueRejectedError('no')],
    ['a rate limit', new RateLimitedError('github', 60_000)],
    ...[
      'TREE_CHANGED',
      'NOTHING_TO_COMMIT',
      'DIFF_UNREADABLE',
      'INVALID_RESPONSE',
      'REMOTE_BRANCH_MOVED',
    ].map((code): [string, unknown] => [code, new PermanentError(code, 'x')]),
  ])('does not count %s, which says nothing about the world outside', (_what, error) => {
    expect(countsForBreaker(error)).toBe(false);
  });

  it.each<[string, unknown]>([
    ['an outage', new TransientError('HTTP_503', 'x')],
    ['a refused login', new PermanentError('GH_AUTH', 'x')],
    ['a base commit whose tests fail', new PermanentError('BASELINE_FAILED', 'x')],
    ['a bug', new TypeError('x')],
  ])('counts %s', (_what, error) => {
    expect(countsForBreaker(error)).toBe(true);
  });
});

describe('CircuitBreaker', () => {
  it('opens at the given number of failures in a row', () => {
    const breaker = new CircuitBreaker(2);
    const states = [breaker.isOpen];

    breaker.recordFailure();
    states.push(breaker.isOpen);
    breaker.recordFailure();
    states.push(breaker.isOpen);

    expect(states).toEqual([false, false, true]);
  });

  it('starts counting again after a success', () => {
    const breaker = new CircuitBreaker(2);

    breaker.recordFailure();
    breaker.recordSuccess();
    breaker.recordFailure();

    expect(breaker.isOpen).toBe(false);
  });

  it('stays open once it is open', () => {
    const breaker = new CircuitBreaker(1);

    breaker.recordFailure();
    breaker.recordSuccess();

    expect(breaker.isOpen).toBe(true);
  });
});
