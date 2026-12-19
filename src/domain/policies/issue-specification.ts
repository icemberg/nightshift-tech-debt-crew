import {
  severityRank,
  type IssueType,
  type Severity,
  type SonarIssue,
} from '../model/sonar-issue.ts';
import { isOutsideRepo, isUnderPrefix } from './repo-path.ts';

/** Specification pattern (ARCHITECTURE.md §5.3): a rule an issue must meet, combinable. */
export abstract class IssueSpecification {
  public abstract isSatisfiedBy(issue: SonarIssue): boolean;

  public and(other: IssueSpecification): IssueSpecification {
    return new AndSpecification(this, other);
  }

  public or(other: IssueSpecification): IssueSpecification {
    return new OrSpecification(this, other);
  }

  public not(): IssueSpecification {
    return new NotSpecification(this);
  }
}

class AndSpecification extends IssueSpecification {
  readonly #left: IssueSpecification;
  readonly #right: IssueSpecification;

  public constructor(left: IssueSpecification, right: IssueSpecification) {
    super();
    this.#left = left;
    this.#right = right;
  }

  public isSatisfiedBy(issue: SonarIssue): boolean {
    return this.#left.isSatisfiedBy(issue) && this.#right.isSatisfiedBy(issue);
  }
}

class OrSpecification extends IssueSpecification {
  readonly #left: IssueSpecification;
  readonly #right: IssueSpecification;

  public constructor(left: IssueSpecification, right: IssueSpecification) {
    super();
    this.#left = left;
    this.#right = right;
  }

  public isSatisfiedBy(issue: SonarIssue): boolean {
    return this.#left.isSatisfiedBy(issue) || this.#right.isSatisfiedBy(issue);
  }
}

class NotSpecification extends IssueSpecification {
  readonly #inner: IssueSpecification;

  public constructor(inner: IssueSpecification) {
    super();
    this.#inner = inner;
  }

  public isSatisfiedBy(issue: SonarIssue): boolean {
    return !this.#inner.isSatisfiedBy(issue);
  }
}

/** The issue's rule key is on the allow-list (exact match). */
export class RuleAllowList extends IssueSpecification {
  readonly #rules: ReadonlySet<string>;

  public constructor(rules: readonly string[]) {
    super();
    this.#rules = new Set(rules);
  }

  public isSatisfiedBy(issue: SonarIssue): boolean {
    return this.#rules.has(issue.rule);
  }
}

/** The issue is no more severe than the given severity. */
export class SeverityAtMost extends IssueSpecification {
  readonly #maxRank: number;

  public constructor(maxSeverity: Severity) {
    super();
    this.#maxRank = severityRank(maxSeverity);
  }

  public isSatisfiedBy(issue: SonarIssue): boolean {
    return severityRank(issue.severity) <= this.#maxRank;
  }
}

/** The issue has one of the given types. */
export class TypeIn extends IssueSpecification {
  readonly #types: ReadonlySet<IssueType>;

  public constructor(types: readonly IssueType[]) {
    super();
    this.#types = new Set(types);
  }

  public isSatisfiedBy(issue: SonarIssue): boolean {
    return this.#types.has(issue.type);
  }
}

/** SonarQube lists no impact on security, whatever the issue's type. */
export class NoSecurityImpact extends IssueSpecification {
  public isSatisfiedBy(issue: SonarIssue): boolean {
    return !issue.hasSecurityImpact;
  }
}

/** SonarQube's effort estimate is at most the given number of minutes. */
export class EffortAtMost extends IssueSpecification {
  readonly #maxMinutes: number;

  public constructor(maxMinutes: number) {
    super();
    this.#maxMinutes = maxMinutes;
  }

  public isSatisfiedBy(issue: SonarIssue): boolean {
    return issue.effortMinutes <= this.#maxMinutes;
  }
}

/** The issue's file is inside the repository and under none of the excluded path prefixes. */
export class PathNotExcluded extends IssueSpecification {
  readonly #prefixes: readonly string[];

  public constructor(prefixes: readonly string[]) {
    super();
    this.#prefixes = Object.freeze([...prefixes]);
  }

  public isSatisfiedBy(issue: SonarIssue): boolean {
    const path = issue.component;
    return !isOutsideRepo(path) && !this.#prefixes.some((prefix) => isUnderPrefix(path, prefix));
  }
}

/** The issue types the crew may ever fix on its own. A VULNERABILITY always needs a human. */
export const FIXABLE_ISSUE_TYPES = ['CODE_SMELL', 'BUG'] as const satisfies readonly IssueType[];
export type FixableIssueType = (typeof FIXABLE_ISSUE_TYPES)[number];

/** The severities the crew may ever fix on its own. A BLOCKER always needs a human. */
export const FIXABLE_SEVERITIES = [
  'INFO',
  'MINOR',
  'MAJOR',
  'CRITICAL',
] as const satisfies readonly Severity[];
export type FixableSeverity = (typeof FIXABLE_SEVERITIES)[number];

export interface SafeIssuePolicyOptions {
  readonly allowedRules: readonly string[];
  readonly allowedTypes: readonly FixableIssueType[];
  readonly maxSeverity: FixableSeverity;
  readonly maxEffortMinutes: number;
  readonly excludedPaths: readonly string[];
}

/**
 * The safe-issue policy: an issue must pass every concrete spec. No option lets a vulnerability or an
 * issue with a security impact through.
 */
export function safeIssuePolicy(options: SafeIssuePolicyOptions): IssueSpecification {
  return (
    new RuleAllowList(options.allowedRules)
      .and(new TypeIn(options.allowedTypes))
      // Again, for a caller that got past the type of allowedTypes.
      .and(new TypeIn(FIXABLE_ISSUE_TYPES))
      .and(new NoSecurityImpact())
      .and(new SeverityAtMost(options.maxSeverity))
      .and(new EffortAtMost(options.maxEffortMinutes))
      .and(new PathNotExcluded(options.excludedPaths))
  );
}
