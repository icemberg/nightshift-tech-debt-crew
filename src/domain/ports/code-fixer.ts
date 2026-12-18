import type { FixTaskState } from '../model/fix-task.ts';

export type FixOutcomeStatus = 'COMPLETED' | 'FAILED' | 'TIMED_OUT';

export interface FixRequest {
  readonly task: FixTaskState;
  /** The fix brief: fixed instructions first, the issue as untrusted data last. */
  readonly brief: string;
  /** What went wrong last time (tests, gate or limits), for a retry. */
  readonly feedback?: string | undefined;
}

export interface FixOutcome {
  readonly status: FixOutcomeStatus;
  /** The fixer's own account of what it did: untrusted text from a model. */
  readonly summary: string;
}

/**
 * Edits the working tree of `task.branch` to fix one issue (adapter: TirionCliCodeFixer). It only
 * edits files: it never commits, pushes or opens a pull request.
 *
 * - Errors: TransientError when the fixer reports that a retry is safe (Tirion exit 75);
 *   PermanentError when it cannot run at all (missing binary, invalid config). A fix that fails
 *   or times out is an outcome (FAILED, TIMED_OUT), not an error.
 * - Not idempotent: every call is a new attempt. The caller prepares the branch first
 *   (Workspace.prepareBranch) and checks the real diff afterwards.
 * - Timeout: TIRION_TIMEOUT_SECONDS. Past it the run is stopped and the outcome is TIMED_OUT.
 */
export interface CodeFixer {
  fix(request: FixRequest): Promise<FixOutcome>;
}
