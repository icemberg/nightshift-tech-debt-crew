import type { SonarIssue } from '../domain/model/sonar-issue.ts';
import type { DiffStats, FixLimits, FixLimitViolation } from '../domain/policies/fix-limits.ts';
import { issueLocalityProblem } from '../domain/policies/issue-locality.ts';
import type { NoGamingPolicy, NoGamingViolation } from '../domain/policies/no-gaming-policy.ts';
import type { HiddenChanges } from '../domain/ports/workspace.ts';

// What becomes of a fix, decided by the policies (ARCHITECTURE.md §5.3). FixIssue carries it out.

/** How the task moves on from a rejected fix: to a human, skipped, or back for another attempt. */
export type RejectionEvent = 'escalate' | 'limits_exceeded' | 'fix_failed';

export type FixVerdict =
  | { readonly kind: 'accepted' }
  | {
      readonly kind: 'rejected';
      readonly event: RejectionEvent;
      readonly rules: readonly string[];
      readonly reason: string;
    };

export interface FixUnderReview {
  readonly issue: Pick<SonarIssue, 'component' | 'line'>;
  readonly diff: DiffStats;
  /** The text after the fix of each changed test file that still exists. */
  readonly testFileTexts: ReadonlyMap<string, string>;
}

export interface FixPolicies {
  readonly fixLimits: FixLimits;
  readonly noGaming: NoGamingPolicy;
}

const ACCEPTED: FixVerdict = Object.freeze({ kind: 'accepted' });
const LISTED_PATHS = 10;

/**
 * What the fixer did beside the diff. Changed git settings could run a command or hide a change, so a person
 * looks; a new ignored file only gets the attempt sent back, as the clean checkout of the tests ignores it.
 */
export function reviewHiddenChanges(hidden: HiddenChanges): FixVerdict {
  if (hidden.gitSettings.length > 0) {
    const reason = `The fixer changed git's own settings, which a diff does not show: ${listOf(hidden.gitSettings)}. They were put back`;
    return rejected('escalate', ['GIT_TAMPERED'], reason);
  }
  if (hidden.ignoredFiles.length > 0) {
    const reason = `The fix created files that git ignores, so its commit would leave them out: ${listOf(hidden.ignoredFiles)}. They were removed; change only files that git tracks`;
    return rejected('fix_failed', ['IGNORED_FILES_ADDED'], reason);
  }
  return ACCEPTED;
}

/** Gaming goes to a human (it tried to hide a problem), a fix over the limits is skipped, and one away from the issue is tried again. */
export function reviewFix(fix: FixUnderReview, policies: FixPolicies): FixVerdict {
  const context = { issuePath: fix.issue.component, testFileTexts: fix.testFileTexts };
  const gaming = policies.noGaming.check(fix.diff, context);
  const limits = policies.fixLimits.check(fix.diff);
  if (gaming.length > 0 || limits.length > 0) {
    const rules = [...gaming, ...limits].map((violation) => violation.rule);
    const event = gaming.length > 0 ? 'escalate' : 'limits_exceeded';
    return rejected(event, rules, rejectionReason(gaming, limits));
  }
  const problem = issueLocalityProblem(fix.issue, fix.diff);
  return problem === undefined
    ? ACCEPTED
    : rejected('fix_failed', ['NOT_NEAR_ISSUE'], `${problem}. Change the code the issue is about`);
}

function rejectionReason(
  gaming: readonly NoGamingViolation[],
  limits: readonly FixLimitViolation[],
): string {
  const parts = [
    gaming.length > 0 ? `NoGamingPolicy: ${details(gaming)}` : '',
    limits.length > 0 ? `FixLimits: ${details(limits)}` : '',
  ];
  return parts.filter((part) => part !== '').join('. ');
}

function details(violations: readonly { readonly detail: string }[]): string {
  return violations.map((violation) => violation.detail).join('; ');
}

function listOf(paths: readonly string[]): string {
  const listed = paths.slice(0, LISTED_PATHS).map((path) => JSON.stringify(path));
  const more = paths.length - listed.length;
  return more > 0 ? `${listed.join(', ')} and ${String(more)} more` : listed.join(', ');
}

function rejected(event: RejectionEvent, rules: readonly string[], reason: string): FixVerdict {
  return Object.freeze({ kind: 'rejected', event, rules: Object.freeze([...rules]), reason });
}
