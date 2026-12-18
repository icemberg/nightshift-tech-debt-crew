import { describe, expect, it } from 'vitest';

import { ProtectedBranchError } from '../../../src/domain/errors.ts';
import {
  BRANCH_PREFIX,
  assertPublishable,
  isPublishable,
  isSafeIssueKey,
} from '../../../src/domain/policies/branch-policy.ts';

describe('isSafeIssueKey', () => {
  it.each(['AX-1', 'AZx_9-k', 'a'])('accepts %j', (key) => {
    expect(isSafeIssueKey(key)).toBe(true);
  });

  it.each(['', 'a/b', 'a b', 'a..b', 'ключ', 'a~1'])('rejects %j', (key) => {
    expect(isSafeIssueKey(key)).toBe(false);
  });
});

describe('isPublishable', () => {
  it.each(['nightshift/AX-1', 'nightshift/AZx_9-k'])('accepts %j', (branch) => {
    expect(isPublishable(branch, 'main')).toBe(true);
  });

  it('uses the nightshift/ prefix', () => {
    expect(BRANCH_PREFIX).toBe('nightshift/');
  });
});

describe('assertPublishable', () => {
  it('accepts a crew branch without throwing', () => {
    expect(() => {
      assertPublishable('nightshift/AX-1', 'main');
    }).not.toThrow();
  });

  it('names the refused branch in the error', () => {
    let caught: unknown;
    try {
      assertPublishable('main', 'main');
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ProtectedBranchError);
    expect((caught as ProtectedBranchError).code).toBe('PROTECTED_BRANCH');
    expect((caught as ProtectedBranchError).message).toContain('"main"');
    expect((caught as ProtectedBranchError).context).toEqual({ branch: 'main' });
  });
});
