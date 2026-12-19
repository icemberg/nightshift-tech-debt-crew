import { describe, expect, it } from 'vitest';

import { loadConfig } from '../../src/config/schema.ts';
import type { SonarIssue } from '../../src/domain/model/sonar-issue.ts';
import {
  FIXABLE_ISSUE_TYPES,
  safeIssuePolicy,
  type FixableIssueType,
  type IssueSpecification,
} from '../../src/domain/policies/issue-specification.ts';
import { apiIssueSchema, toSonarIssue } from '../../src/infrastructure/sonar/issue-translation.ts';
import { configErrorFor, validConfigEnv } from '../support/config-env.ts';
import { anIssue } from '../support/domain.ts';
import { SONAR_PROJECT, anApiIssue } from '../support/sonar.ts';

const RELIABILITY = { softwareQuality: 'RELIABILITY', severity: 'LOW' };
const MAINTAINABILITY = { softwareQuality: 'MAINTAINABILITY', severity: 'LOW' };
const SECURITY = { softwareQuality: 'SECURITY', severity: 'INFO' };

/** The widest policy the settings allow, but for the types. */
function policyFor(allowedTypes: readonly FixableIssueType[]): IssueSpecification {
  return safeIssuePolicy({
    allowedRules: ['java:S1118'],
    allowedTypes,
    maxSeverity: 'CRITICAL',
    maxEffortMinutes: 30,
    excludedPaths: [],
  });
}

describe('vulnerabilities', () => {
  it.each(['VULNERABILITY', 'CODE_SMELL,VULNERABILITY', 'VULNERABILITY,BUG', 'vulnerability'])(
    'cannot be allowed by ALLOWED_TYPES=%s',
    (value) => {
      const error = configErrorFor(validConfigEnv({ ALLOWED_TYPES: value }));

      expect(error.context).toEqual({ variables: ['ALLOWED_TYPES'] });
    },
  );

  it.each(['CODE_SMELL', 'BUG', 'CODE_SMELL,BUG'])(
    'are never safe to fix with ALLOWED_TYPES=%s',
    (value) => {
      const { ALLOWED_TYPES } = loadConfig(validConfigEnv({ ALLOWED_TYPES: value }));
      const policy = policyFor(ALLOWED_TYPES);

      expect(policy.isSatisfiedBy(anIssue({ type: ALLOWED_TYPES[0]! }))).toBe(true);
      expect(policy.isSatisfiedBy(anIssue({ type: 'VULNERABILITY' }))).toBe(false);
    },
  );

  it('are refused by the policy even when its options are forced to allow them', () => {
    const forced = ['BUG', 'VULNERABILITY'] as unknown as readonly FixableIssueType[];
    const policy = policyFor(forced);

    expect(policy.isSatisfiedBy(anIssue({ type: 'BUG' }))).toBe(true);
    expect(policy.isSatisfiedBy(anIssue({ type: 'VULNERABILITY' }))).toBe(false);
  });
});

describe.each(FIXABLE_ISSUE_TYPES)('issues of type %s with a security impact', (type) => {
  /** The issue as the crew sees it when SonarQube answers with these impacts. */
  function answered(impacts: readonly (typeof SECURITY)[]): SonarIssue {
    const answer = apiIssueSchema.parse(anApiIssue({ type, severity: 'INFO', impacts }));
    return toSonarIssue(answer, SONAR_PROJECT)!;
  }

  it.each([
    ['alone', [SECURITY]],
    ['first', [SECURITY, RELIABILITY]],
    ['among others', [MAINTAINABILITY, SECURITY, RELIABILITY]],
  ])('are never safe to fix: %s', (_place, impacts) => {
    const policy = policyFor(FIXABLE_ISSUE_TYPES);
    const others = impacts.filter((impact) => impact !== SECURITY);

    expect(policy.isSatisfiedBy(answered(others))).toBe(true);
    expect(policy.isSatisfiedBy(answered(impacts))).toBe(false);
  });
});
