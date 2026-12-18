import { describe, expect, it } from 'vitest';

import {
  DomainError,
  FixGamingError,
  FixLimitsExceededError,
  IllegalTransitionError,
  InfrastructureError,
  IssueRejectedError,
  NightShiftError,
  PermanentError,
  ProtectedBranchError,
  TransientError,
  TaskNotFoundError,
  TaskRecordError,
  TruncationLimitError,
  AttemptCommitMismatchError,
} from '../../../src/domain/errors.ts';
import type { FixLimitViolation } from '../../../src/domain/policies/fix-limits.ts';
import type { NoGamingViolation } from '../../../src/domain/policies/no-gaming-policy.ts';

describe('PermanentError', () => {
  it('keeps its stable code and message', () => {
    const error = new PermanentError('SONAR_AUTH', 'SonarQube rejected the token');

    expect(error.code).toBe('SONAR_AUTH');
    expect(error.message).toBe('SonarQube rejected the token');
  });

  it('is an InfrastructureError, a NightShiftError and an Error', () => {
    const error = new PermanentError('SONAR_AUTH', 'rejected');

    expect(error).toBeInstanceOf(InfrastructureError);
    expect(error).toBeInstanceOf(NightShiftError);
    expect(error).toBeInstanceOf(Error);
  });

  it('names itself after its class', () => {
    expect(new PermanentError('SONAR_AUTH', 'rejected').name).toBe('PermanentError');
  });

  it('keeps the underlying cause', () => {
    const cause = new Error('HTTP 401');

    expect(new PermanentError('SONAR_AUTH', 'rejected', { cause }).cause).toBe(cause);
  });

  it('freezes a copy of its context', () => {
    const context = { variable: 'SONAR_TOKEN' };
    const error = new PermanentError('SONAR_AUTH', 'rejected', { context });

    context.variable = 'changed';

    expect(error.context).toEqual({ variable: 'SONAR_TOKEN' });
    expect(Object.isFrozen(error.context)).toBe(true);
  });

  it('has an empty context and no cause when none is given', () => {
    const error = new PermanentError('SONAR_AUTH', 'rejected');

    expect(error.context).toEqual({});
    expect(error.cause).toBeUndefined();
  });
});

describe('TransientError', () => {
  it('is an InfrastructureError and not a DomainError', () => {
    const error = new TransientError('SONAR_UNAVAILABLE', 'HTTP 503');

    expect(error).toBeInstanceOf(InfrastructureError);
    expect(error).not.toBeInstanceOf(DomainError);
    expect(error.code).toBe('SONAR_UNAVAILABLE');
  });
});

describe('domain errors', () => {
  it.each([
    ['ILLEGAL_TRANSITION', new IllegalTransitionError('refused', { taskKey: 'AX-1' })],
    ['FIX_LIMITS_EXCEEDED', new FixLimitsExceededError([])],
    ['FIX_GAMING', new FixGamingError([])],
    ['PROTECTED_BRANCH', new ProtectedBranchError('main')],
    ['ISSUE_REJECTED', new IssueRejectedError('rejected')],
    ['TRUNCATION_LIMIT_TOO_SMALL', new TruncationLimitError(10, 100)],
    ['TASK_NOT_FOUND', new TaskNotFoundError('AX-1')],
    ['TASK_RECORD_MISSING', new TaskRecordError('AX-1', 'FIXED', 'a commit')],
    ['ATTEMPT_COMMIT_MISMATCH', new AttemptCommitMismatchError('AX-1', 'a', 'b')],
  ] as const)('%s is a DomainError, never an InfrastructureError', (code, error) => {
    expect(error.code).toBe(code);
    expect(error).toBeInstanceOf(DomainError);
    expect(error).toBeInstanceOf(NightShiftError);
    expect(error).not.toBeInstanceOf(InfrastructureError);
  });

  it('IllegalTransitionError keeps its context', () => {
    const error = new IllegalTransitionError('refused', { taskKey: 'AX-1', from: 'QUEUED' });

    expect(error.context).toEqual({ taskKey: 'AX-1', from: 'QUEUED' });
  });

  it('FixLimitsExceededError lists every violation', () => {
    const violations: FixLimitViolation[] = [
      { rule: 'TOO_MANY_FILES', detail: '4 files changed; the limit is 3' },
      { rule: 'BINARY_FILE', detail: '"logo.png" is binary' },
    ];
    const error = new FixLimitsExceededError(violations);

    expect(error.message).toContain('4 files changed; the limit is 3');
    expect(error.message).toContain('"logo.png" is binary');
    expect(error.violations).toEqual(violations);
    expect(error.context).toEqual({ violations });
  });

  it('FixGamingError lists every violation and keeps a frozen copy', () => {
    const violations: NoGamingViolation[] = [
      {
        rule: 'SUPPRESSION_ADDED',
        path: 'A.java',
        detail: '"A.java" adds NOSONAR on added line 1',
      },
    ];
    const error = new FixGamingError(violations);

    violations.push({ rule: 'SYMLINK', path: 'lib', detail: '"lib" is a symlink' });

    expect(error.message).toContain('"A.java" adds NOSONAR on added line 1');
    expect(error.violations).toHaveLength(1);
    expect(Object.isFrozen(error.violations)).toBe(true);
    expect(error.context).toEqual({ violations: [violations[0]] });
  });

  it('FixLimitsExceededError keeps a frozen copy of the violations', () => {
    const violations: FixLimitViolation[] = [{ rule: 'BINARY_FILE', detail: 'binary' }];
    const error = new FixLimitsExceededError(violations);

    violations.push({ rule: 'TOO_MANY_LINES', detail: 'more' });

    expect(error.violations).toHaveLength(1);
    expect(Object.isFrozen(error.violations)).toBe(true);
    expect(error.context).toEqual({ violations: [violations[0]] });
  });

  it('IssueRejectedError keeps the context it is given', () => {
    const error = new IssueRejectedError('rejected', { rule: 'java:S106' });

    expect(error.context).toEqual({ rule: 'java:S106' });
  });

  it('IssueRejectedError has an empty context when none is given', () => {
    expect(new IssueRejectedError('rejected').context).toEqual({});
  });

  it('TaskNotFoundError names the key', () => {
    const error = new TaskNotFoundError('AX-9');

    expect(error.message).toContain('"AX-9"');
    expect(error.context).toEqual({ key: 'AX-9' });
  });

  it('TaskRecordError names the status and what is missing', () => {
    const error = new TaskRecordError('AX-1', 'READY', 'a pull request');

    expect(error.message).toBe('Task AX-1 is READY but has no recorded a pull request');
    expect(error.context).toEqual({ key: 'AX-1', status: 'READY', missing: 'a pull request' });
  });

  it.each([
    ['b'.repeat(40), `found ${'b'.repeat(40)}`],
    [undefined, 'found none'],
  ])('AttemptCommitMismatchError names both commits (found %s)', (found, text) => {
    const error = new AttemptCommitMismatchError('AX-1', 'a'.repeat(40), found);

    expect(error.message).toContain(text);
    expect(error.context).toEqual({ key: 'AX-1', recorded: 'a'.repeat(40), found });
  });

  it('TruncationLimitError names the limit and the minimum', () => {
    const error = new TruncationLimitError(10, 100);

    expect(error.message).toContain('at least 100');
    expect(error.context).toEqual({ maxChars: 10, minimum: 100 });
  });
});
