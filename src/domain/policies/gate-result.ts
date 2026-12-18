export type GateStatus = 'PENDING' | 'PASSED' | 'FAILED';

/** The verdict of one finished SonarQube analysis. */
export type AnalysisStatus = Exclude<GateStatus, 'PENDING'>;

/** One quality gate condition that failed, e.g. coverage on new code below its threshold. */
export interface GateCondition {
  readonly metric: string;
  readonly actual?: string | undefined;
  readonly threshold?: string | undefined;
}

/** SonarQube's latest analysis of a pull request, and the commit it analysed. */
export interface GateAnalysis {
  readonly sha: string;
  readonly status: AnalysisStatus;
  readonly failedConditions: readonly GateCondition[];
}

/** The gate for one exact commit. `analyzedSha` is the commit SonarQube last analysed, if any. */
export interface GateResult {
  readonly status: GateStatus;
  readonly analyzedSha: string | undefined;
  readonly failedConditions: readonly GateCondition[];
}

// A full SHA-1 or SHA-256 object name. A short SHA could match more than one commit.
const FULL_SHA = /^(?:[\da-f]{40}|[\da-f]{64})$/i;

/**
 * The gate result for commit `sha`, given the latest analysis. An analysis of any other commit (an
 * older push, a short-SHA prefix) reads as PENDING and carries none of its conditions, so a stale
 * PASSED can never let a newer commit through.
 */
export function gateResultForCommit(sha: string, latest: GateAnalysis | undefined): GateResult {
  if (latest === undefined || !isSameCommit(sha, latest.sha)) {
    return Object.freeze({
      status: 'PENDING',
      analyzedSha: latest?.sha,
      failedConditions: Object.freeze([]),
    });
  }
  return Object.freeze({
    status: latest.status,
    analyzedSha: latest.sha,
    failedConditions: Object.freeze([...latest.failedConditions]),
  });
}

/** True when both are full object names of the same commit; the case of the hex digits is ignored. */
export function isSameCommit(left: string, right: string): boolean {
  return FULL_SHA.test(left) && FULL_SHA.test(right) && left.toLowerCase() === right.toLowerCase();
}
