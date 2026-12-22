import type { TestCounts } from './test-runner.ts';

/**
 * The test counts of base commits, kept across nights, so that the tests of a commit run once to tell
 * whether a fix ran fewer of them (adapter: FileTestBaselines, in STATE_DIR/test-baselines).
 *
 * - Errors: PermanentError when the store cannot be read or written, or holds something unreadable;
 *   PermanentError INVALID_COMMIT for anything but a full commit id.
 * - Idempotent: saving the same counts again changes nothing.
 * - Timeout: none needed; it only reads and writes local files.
 */
export interface TestBaselines {
  /** The counts saved for this commit, or undefined when none are. */
  get(commit: string): Promise<TestCounts | undefined>;
  save(commit: string, counts: TestCounts): Promise<void>;
}
