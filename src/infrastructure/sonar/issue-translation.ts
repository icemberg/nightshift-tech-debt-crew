import { z } from 'zod';

import { PermanentError } from '../../domain/errors.ts';
import {
  ISSUE_TYPES,
  SEVERITIES,
  severityRank,
  type IssueType,
  type Severity,
  type SonarIssue,
} from '../../domain/model/sonar-issue.ts';

// SonarQube Cloud describes an issue twice: the older `type` and `severity`, and the newer `impacts`.
// The two can disagree, and either may be missing, so the crew's one type and severity are decided
// here (ARCHITECTURE.md §5.1).

const SOFTWARE_QUALITIES = ['MAINTAINABILITY', 'RELIABILITY', 'SECURITY'] as const;
type SoftwareQuality = (typeof SOFTWARE_QUALITIES)[number];

const IMPACT_SEVERITIES = ['INFO', 'LOW', 'MEDIUM', 'HIGH', 'BLOCKER'] as const;

const SEVERITY_OF_IMPACT: ReadonlyMap<(typeof IMPACT_SEVERITIES)[number], Severity> = new Map([
  ['INFO', 'INFO'],
  ['LOW', 'MINOR'],
  ['MEDIUM', 'MAJOR'],
  ['HIGH', 'CRITICAL'],
  ['BLOCKER', 'BLOCKER'],
]);

const impactSchema = z.object({
  softwareQuality: z.enum(SOFTWARE_QUALITIES),
  severity: z.enum(IMPACT_SEVERITIES),
});

/** The fields the crew reads of an issue in `api/issues/search`; SonarQube may add others. */
export const apiIssueSchema = z
  .object({
    key: z.string().min(1),
    rule: z.string().min(1),
    /** `<project key>:<path>`, or only the project key for an issue on the project itself. */
    component: z.string().min(1),
    message: z.string(),
    line: z.int().positive().optional(),
    effort: z.string().optional(),
    type: z.enum(ISSUE_TYPES).optional(),
    severity: z.enum(SEVERITIES).optional(),
    impacts: z.array(impactSchema).default([]),
    cleanCodeAttribute: z.string().min(1).optional(),
    updateDate: z.string().optional(),
  })
  // A missing severity is allowed: highestSeverity then gives the one the policy rejects.
  .refine((issue) => issue.impacts.length > 0 || issue.type !== undefined, {
    error: 'An issue needs impacts or a type',
  });

export type ApiIssue = z.infer<typeof apiIssueSchema>;

/** An effort nobody can accept: the policy then rejects an issue whose effort is unknown. */
export const UNKNOWN_EFFORT_MINUTES = Number.MAX_SAFE_INTEGER;

/** The units of an effort in the order SonarQube writes them; its day is 8 working hours. */
const MINUTES_IN_UNIT = [
  ['d', 8 * 60],
  ['h', 60],
  ['min', 1],
] as const;

/**
 * The issue in domain terms, or undefined for an issue on the project itself, which has no file to
 * fix.
 *
 * @throws PermanentError FOREIGN_ISSUE for an issue of another project: SonarQube ignores parameters
 *   it does not know, so a wrong request could return every public project's issues.
 */
export function toSonarIssue(issue: ApiIssue, projectKey: string): SonarIssue | undefined {
  if (issue.component === projectKey) {
    return undefined;
  }
  const prefix = `${projectKey}:`;
  if (!issue.component.startsWith(prefix)) {
    const message = 'SonarQube returned an issue of another project; none of them were used';
    throw new PermanentError('FOREIGN_ISSUE', message, { context: { projectKey } });
  }
  return Object.freeze({
    key: issue.key,
    rule: issue.rule,
    type: issue.type ?? typeFromImpacts(issue),
    severity: highestSeverity(issue),
    component: issue.component.slice(prefix.length),
    line: issue.line,
    message: issue.message,
    effortMinutes: effortMinutes(issue.effort),
    hasSecurityImpact: hasImpactOn('SECURITY', issue),
    cleanCodeAttribute: issue.cleanCodeAttribute,
    updatedAt: isoDate(issue.updateDate),
  });
}

/** SonarQube writes the time zone without a colon, as in `2026-12-18T16:36:53+0000`. */
function isoDate(date = ''): string | undefined {
  const time = Date.parse(date.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  return Number.isNaN(time) ? undefined : new Date(time).toISOString();
}

function hasImpactOn(quality: SoftwareQuality, issue: ApiIssue): boolean {
  return issue.impacts.some((impact) => impact.softwareQuality === quality);
}

function typeFromImpacts(issue: ApiIssue): IssueType {
  if (hasImpactOn('SECURITY', issue)) {
    return 'VULNERABILITY';
  }
  return hasImpactOn('RELIABILITY', issue) ? 'BUG' : 'CODE_SMELL';
}

/**
 * The highest of the older severity and every impact, so a disagreement never looks safer. An issue
 * with neither is a BLOCKER: nothing says it is safe.
 */
function highestSeverity(issue: ApiIssue): Severity {
  const fromImpacts = issue.impacts.map(
    (impact) => SEVERITY_OF_IMPACT.get(impact.severity) ?? 'BLOCKER',
  );
  const severities = issue.severity === undefined ? fromImpacts : [...fromImpacts, issue.severity];
  if (severities.length === 0) {
    return 'BLOCKER';
  }
  return severities.reduce<Severity>(
    (highest, severity) => (severityRank(severity) > severityRank(highest) ? severity : highest),
    'INFO',
  );
}

/** Minutes of an effort such as `5min`, `1h30min` or `2d`; anything else is unknown. */
export function effortMinutes(effort = ''): number {
  let rest = effort;
  let minutes = 0;
  for (const [unit, size] of MINUTES_IN_UNIT.filter(([name]) => effort.includes(name))) {
    const end = rest.indexOf(unit);
    const amount = rest.slice(0, end);
    if (!/^\d+$/.test(amount)) {
      return UNKNOWN_EFFORT_MINUTES;
    }
    minutes += Number(amount) * size;
    rest = rest.slice(end + unit.length);
  }
  return effort === '' || rest !== '' ? UNKNOWN_EFFORT_MINUTES : minutes;
}
