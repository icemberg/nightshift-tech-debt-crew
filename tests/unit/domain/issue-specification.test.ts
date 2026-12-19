import { describe, expect, it } from 'vitest';

import {
  EffortAtMost,
  NoSecurityImpact,
  PathNotExcluded,
  RuleAllowList,
  SeverityAtMost,
  TypeIn,
  safeIssuePolicy,
  type IssueSpecification,
} from '../../../src/domain/policies/issue-specification.ts';
import { anIssue } from '../../support/domain.ts';

const ACCEPT_ALL: IssueSpecification = new EffortAtMost(Number.MAX_SAFE_INTEGER);
const REJECT_ALL: IssueSpecification = ACCEPT_ALL.not();

describe('RuleAllowList', () => {
  it('accepts a listed rule', () => {
    expect(new RuleAllowList(['java:S1118']).isSatisfiedBy(anIssue())).toBe(true);
  });

  it('rejects an unlisted rule', () => {
    const issue = anIssue({ rule: 'java:S106' });

    expect(new RuleAllowList(['java:S1118']).isSatisfiedBy(issue)).toBe(false);
  });

  it('matches rule keys exactly', () => {
    const issue = anIssue({ rule: 'JAVA:S1118' });

    expect(new RuleAllowList(['java:S1118']).isSatisfiedBy(issue)).toBe(false);
  });
});

describe('SeverityAtMost', () => {
  it.each(['INFO', 'MINOR'] as const)('accepts %s up to MINOR', (severity) => {
    expect(new SeverityAtMost('MINOR').isSatisfiedBy(anIssue({ severity }))).toBe(true);
  });

  it.each(['MAJOR', 'CRITICAL', 'BLOCKER'] as const)('rejects %s above MINOR', (severity) => {
    expect(new SeverityAtMost('MINOR').isSatisfiedBy(anIssue({ severity }))).toBe(false);
  });
});

describe('TypeIn', () => {
  it('accepts a listed type', () => {
    expect(new TypeIn(['CODE_SMELL']).isSatisfiedBy(anIssue())).toBe(true);
  });

  it('rejects an unlisted type', () => {
    expect(new TypeIn(['CODE_SMELL']).isSatisfiedBy(anIssue({ type: 'BUG' }))).toBe(false);
  });
});

describe('NoSecurityImpact', () => {
  it.each([
    [false, true],
    [true, false],
  ])('with hasSecurityImpact %s answers %s', (hasSecurityImpact, expected) => {
    expect(new NoSecurityImpact().isSatisfiedBy(anIssue({ hasSecurityImpact }))).toBe(expected);
  });
});

describe('EffortAtMost', () => {
  it('accepts effort at the limit', () => {
    expect(new EffortAtMost(30).isSatisfiedBy(anIssue({ effortMinutes: 30 }))).toBe(true);
  });

  it('rejects effort over the limit', () => {
    expect(new EffortAtMost(30).isSatisfiedBy(anIssue({ effortMinutes: 31 }))).toBe(false);
  });
});

describe('PathNotExcluded', () => {
  const spec = new PathNotExcluded(['src/generated', 'legacy/']);

  it.each(['src/main/java/App.java', 'src/generated-docs/A.java', 'legacyCode/B.java'])(
    'accepts %s',
    (component) => {
      expect(spec.isSatisfiedBy(anIssue({ component }))).toBe(true);
    },
  );

  it.each([
    'src/generated/A.java',
    'SRC\\Generated\\A.java',
    'legacy/B.java',
    './legacy/B.java',
    'src/../legacy/B.java',
  ])('rejects %s under an excluded prefix', (component) => {
    expect(spec.isSatisfiedBy(anIssue({ component }))).toBe(false);
  });

  it.each(['../outside/A.java', '/etc/passwd', 'C:\\repo\\A.java'])(
    'rejects %s outside the repository',
    (component) => {
      expect(new PathNotExcluded([]).isSatisfiedBy(anIssue({ component }))).toBe(false);
    },
  );
});

describe('composition', () => {
  it.each([
    [ACCEPT_ALL, ACCEPT_ALL, true],
    [ACCEPT_ALL, REJECT_ALL, false],
    [REJECT_ALL, ACCEPT_ALL, false],
    [REJECT_ALL, REJECT_ALL, false],
  ])('and: %#', (left, right, expected) => {
    expect(left.and(right).isSatisfiedBy(anIssue())).toBe(expected);
  });

  it.each([
    [ACCEPT_ALL, ACCEPT_ALL, true],
    [ACCEPT_ALL, REJECT_ALL, true],
    [REJECT_ALL, ACCEPT_ALL, true],
    [REJECT_ALL, REJECT_ALL, false],
  ])('or: %#', (left, right, expected) => {
    expect(left.or(right).isSatisfiedBy(anIssue())).toBe(expected);
  });

  it('not inverts a spec', () => {
    expect(ACCEPT_ALL.isSatisfiedBy(anIssue())).toBe(true);
    expect(REJECT_ALL.isSatisfiedBy(anIssue())).toBe(false);
    expect(REJECT_ALL.not().isSatisfiedBy(anIssue())).toBe(true);
  });
});

describe('safeIssuePolicy', () => {
  const policy = safeIssuePolicy({
    allowedRules: ['java:S1118'],
    allowedTypes: ['CODE_SMELL'],
    maxSeverity: 'MINOR',
    maxEffortMinutes: 30,
    excludedPaths: ['src/generated'],
  });

  it('accepts a small, allowed code smell', () => {
    expect(policy.isSatisfiedBy(anIssue())).toBe(true);
  });

  it.each([
    ['a type that is not allowed', anIssue({ type: 'BUG' })],
    ['a vulnerability', anIssue({ type: 'VULNERABILITY' })],
    ['a code smell with a security impact', anIssue({ hasSecurityImpact: true })],
    ['a rule not on the allow-list', anIssue({ rule: 'java:S106' })],
    ['a too severe issue', anIssue({ severity: 'MAJOR' })],
    ['too much effort', anIssue({ effortMinutes: 31 })],
    ['an excluded path', anIssue({ component: 'src/generated/A.java' })],
    ['a path outside the repository', anIssue({ component: '../A.java' })],
  ])('rejects %s', (_case, issue) => {
    expect(policy.isSatisfiedBy(issue)).toBe(false);
  });
});
