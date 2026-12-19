import type { FixTaskState } from '../model/fix-task.ts';

/** REFUSED: the model declined the task or gave no answer, so trying again would not help. */
export type FixOutcomeStatus = 'COMPLETED' | 'FAILED' | 'TIMED_OUT' | 'REFUSED';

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
 *   PermanentError when it cannot run at all (missing binary, invalid config) or is stopped because
 *   the crew is stopping (INTERRUPTED). A fix that fails, times out or is refused is an outcome
 *   (FAILED, TIMED_OUT, REFUSED), not an error.
 * - Not idempotent: every call is a new attempt. The caller prepares the branch first
 *   (Workspace.prepareBranch) and checks the real diff afterwards.
 * - Timeout: TIRION_TIMEOUT_SECONDS. Past it the run is stopped and the outcome is TIMED_OUT.
 */
export interface CodeFixer {
  fix(request: FixRequest): Promise<FixOutcome>;
}
