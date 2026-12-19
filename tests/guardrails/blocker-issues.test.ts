import { describe, expect, it } from 'vitest';

import { loadConfig } from '../../src/config/schema.ts';
import {
  FIXABLE_SEVERITIES,
  safeIssuePolicy,
} from '../../src/domain/policies/issue-specification.ts';
import { configErrorFor, validConfigEnv } from '../support/config-env.ts';
import { anIssue } from '../support/domain.ts';

describe('blocker issues', () => {
  it('cannot be allowed by MAX_SEVERITY', () => {
    const error = configErrorFor(validConfigEnv({ MAX_SEVERITY: 'BLOCKER' }));

    expect(error.context).toEqual({ variables: ['MAX_SEVERITY'] });
  });

  it.each(FIXABLE_SEVERITIES)('are never safe to fix with MAX_SEVERITY=%s', (severity) => {
    const config = loadConfig(validConfigEnv({ MAX_SEVERITY: severity }));
    const issue = anIssue({ severity: 'INFO' });
    const policy = safeIssuePolicy({
      allowedRules: [issue.rule],
      allowedTypes: config.ALLOWED_TYPES,
      maxSeverity: config.MAX_SEVERITY,
      maxEffortMinutes: issue.effortMinutes,
      excludedPaths: [],
    });

    expect(policy.isSatisfiedBy(issue)).toBe(true);
    expect(policy.isSatisfiedBy({ ...issue, severity: 'BLOCKER' })).toBe(false);
  });
});
