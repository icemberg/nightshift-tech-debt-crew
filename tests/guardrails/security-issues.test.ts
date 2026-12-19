import { describe, expect, it } from 'vitest';

import type { SonarIssue } from '../../src/domain/model/sonar-issue.ts';
import { safeIssuePolicy } from '../../src/domain/policies/issue-specification.ts';
import { apiIssueSchema, toSonarIssue } from '../../src/infrastructure/sonar/issue-translation.ts';
import { SONAR_PROJECT, anApiIssue } from '../support/sonar.ts';

const RELIABILITY = { softwareQuality: 'RELIABILITY', severity: 'LOW' };
const MAINTAINABILITY = { softwareQuality: 'MAINTAINABILITY', severity: 'LOW' };
const SECURITY = { softwareQuality: 'SECURITY', severity: 'INFO' };

describe('issues with a security impact', () => {
  const type = 'CODE_SMELL';

  /** The issue as the crew sees it when SonarQube answers with these impacts. */
  function answered(impacts: readonly (typeof SECURITY)[]): SonarIssue {
    const answer = apiIssueSchema.parse(anApiIssue({ type, severity: 'INFO', impacts }));
    return toSonarIssue(answer, SONAR_PROJECT)!;
  }

  it.each([
    ['alone', [SECURITY]],
    ['first', [SECURITY, RELIABILITY]],
    ['among others', [MAINTAINABILITY, SECURITY, RELIABILITY]],
  ])('are never safe to fix, whatever the type: %s', (_place, impacts) => {
    const policy = safeIssuePolicy({
      allowedRules: ['java:S1118'],
      maxSeverity: 'CRITICAL',
      maxEffortMinutes: 30,
      excludedPaths: [],
    });
    const others = impacts.filter((impact) => impact !== SECURITY);

    expect(policy.isSatisfiedBy(answered(others))).toBe(true);
    expect(policy.isSatisfiedBy(answered(impacts))).toBe(false);
  });
});
