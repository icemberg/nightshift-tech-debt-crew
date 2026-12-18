import type { GateResult } from '../policies/gate-result.ts';

export interface GateQuery {
  readonly pr: number;
  /** The exact commit the gate must be for: the SHA Workspace.publish returned. */
  readonly sha: string;
}

/**
 * SonarQube's quality gate for one pull request at one exact commit (adapter:
 * SonarCloudQualityGate). A result for any commit other than `sha` reads as PENDING, never as the
 * older result; gateResultForCommit decides this for every adapter.
 *
 * - Errors: TransientError on a timeout, HTTP 429 or 5xx; PermanentError on rejected auth or an
 *   unknown pull request. No analysis yet is PENDING, not an error.
 * - Idempotent: read only and repeatable.
 * - Timeout: every request has the adapter's timeout. The overall wait for the gate belongs to
 *   VerifyFix, which polls through Clock.wait.
 */
export interface QualityGate {
  status(query: GateQuery): Promise<GateResult>;
}
