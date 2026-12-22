/** SonarQube severities, lowest first. */
export const SEVERITIES = ['INFO', 'MINOR', 'MAJOR', 'CRITICAL', 'BLOCKER'] as const;
export type Severity = (typeof SEVERITIES)[number];

export const ISSUE_TYPES = ['BUG', 'VULNERABILITY', 'CODE_SMELL'] as const;
export type IssueType = (typeof ISSUE_TYPES)[number];

/** Immutable snapshot of one SonarQube issue, already translated into domain terms. */
export interface SonarIssue {
  readonly key: string;
  readonly rule: string;
  readonly type: IssueType;
  readonly severity: Severity;
  /** File path relative to the target repository root. */
  readonly component: string;
  readonly line?: number | undefined;
  readonly message: string;
  readonly effortMinutes: number;
  /** SonarQube lists an impact on security, whatever the type. The policy always refuses such an issue. */
  readonly hasSecurityImpact: boolean;
  /** What the code lacks in SonarQube's clean-code terms, e.g. `CLEAR`. For briefs, not for policy. */
  readonly cleanCodeAttribute?: string | undefined;
  /** When SonarQube last changed the issue, as an ISO date; undefined when it does not say. */
  readonly updatedAt?: string | undefined;
}

/** Position of a severity in SEVERITIES: a higher rank is more severe. */
export function severityRank(severity: Severity): number {
  return SEVERITIES.indexOf(severity);
}
