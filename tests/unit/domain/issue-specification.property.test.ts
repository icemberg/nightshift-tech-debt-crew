import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { ISSUE_TYPES, SEVERITIES, type SonarIssue } from '../../../src/domain/model/sonar-issue.ts';
import {
  EffortAtMost,
  FIXABLE_ISSUE_TYPES,
  FIXABLE_SEVERITIES,
  NoSecurityImpact,
  PathNotExcluded,
  RuleAllowList,
  SeverityAtMost,
  TypeIn,
  safeIssuePolicy,
  type IssueSpecification,
} from '../../../src/domain/policies/issue-specification.ts';

const RULES = ['java:S1118', 'java:S1481', 'java:S106'];
const PATHS = ['src/A.java', 'gen/B.java', 'src\\gen\\C.java', '../D.java', '/abs/E.java', 'GEN/F'];

const issues: fc.Arbitrary<SonarIssue> = fc.record({
  key: fc.constant('AX-1'),
  rule: fc.constantFrom(...RULES),
  type: fc.constantFrom(...ISSUE_TYPES),
  severity: fc.constantFrom(...SEVERITIES),
  component: fc.constantFrom(...PATHS),
  line: fc.integer({ min: 1, max: 500 }),
  message: fc.string(),
  effortMinutes: fc.integer({ min: 0, max: 120 }),
  hasSecurityImpact: fc.boolean(),
});

const leafSpecs: fc.Arbitrary<IssueSpecification> = fc.oneof(
  fc.subarray(RULES).map((rules) => new RuleAllowList(rules)),
  fc.constantFrom(...SEVERITIES).map((severity) => new SeverityAtMost(severity)),
  fc.subarray([...ISSUE_TYPES]).map((types) => new TypeIn(types)),
  fc.constant(new NoSecurityImpact()),
  fc.integer({ min: 0, max: 120 }).map((minutes) => new EffortAtMost(minutes)),
  fc.subarray(['gen', 'src/gen', 'docs']).map((prefixes) => new PathNotExcluded(prefixes)),
);

const policyOptions = fc.record({
  allowedRules: fc.subarray(RULES),
  allowedTypes: fc.subarray([...FIXABLE_ISSUE_TYPES]),
  maxSeverity: fc.constantFrom(...FIXABLE_SEVERITIES),
  maxEffortMinutes: fc.integer({ min: 0, max: 120 }),
  excludedPaths: fc.subarray(['gen', 'src/gen', 'docs']),
});

describe('issue specification properties', () => {
  it('and, or and not follow boolean logic for any issue', async () => {
    await fc.assert(
      fc.property(leafSpecs, leafSpecs, issues, (left, right, issue) => {
        const a = left.isSatisfiedBy(issue);
        const b = right.isSatisfiedBy(issue);

        expect(left.and(right).isSatisfiedBy(issue)).toBe(a && b);
        expect(left.or(right).isSatisfiedBy(issue)).toBe(a || b);
        expect(left.not().isSatisfiedBy(issue)).toBe(!a);
      }),
    );
  });

  it('the safe policy accepts an issue exactly when every part accepts it', async () => {
    await fc.assert(
      fc.property(policyOptions, issues, (options, issue) => {
        const parts = [
          new RuleAllowList(options.allowedRules),
          new TypeIn(options.allowedTypes),
          new NoSecurityImpact(),
          new SeverityAtMost(options.maxSeverity),
          new EffortAtMost(options.maxEffortMinutes),
          new PathNotExcluded(options.excludedPaths),
        ];
        const everyPart = parts.every((part) => part.isSatisfiedBy(issue));

        expect(safeIssuePolicy(options).isSatisfiedBy(issue)).toBe(everyPart);
      }),
    );
  });

  it('the safe policy never accepts a blocker', async () => {
    await fc.assert(
      fc.property(policyOptions, issues, (options, issue) => {
        const blocker = { ...issue, severity: 'BLOCKER' } as const;

        expect(safeIssuePolicy(options).isSatisfiedBy(blocker)).toBe(false);
      }),
    );
  });

  it('the safe policy never accepts an issue with a security impact', async () => {
    await fc.assert(
      fc.property(policyOptions, issues, (options, issue) => {
        const withImpact = { ...issue, hasSecurityImpact: true };

        expect(safeIssuePolicy(options).isSatisfiedBy(withImpact)).toBe(false);
      }),
    );
  });

  it('the safe policy never accepts a vulnerability', async () => {
    await fc.assert(
      fc.property(policyOptions, issues, (options, issue) => {
        const vulnerability = { ...issue, type: 'VULNERABILITY' } as const;

        expect(safeIssuePolicy(options).isSatisfiedBy(vulnerability)).toBe(false);
      }),
    );
  });
});
