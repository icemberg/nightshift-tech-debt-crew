import { describe, expect, it } from 'vitest';

import { CircuitBreaker } from '../../../src/domain/policies/circuit-breaker.ts';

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
