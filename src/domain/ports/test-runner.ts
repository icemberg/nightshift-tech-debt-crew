export type TestResultStatus = 'PASSED' | 'FAILED' | 'TIMED_OUT';

/** What the test reports of a run say: every test, the skipped ones included, and the skipped ones. */
export interface TestCounts {
  readonly tests: number;
  readonly skipped: number;
}

export interface TestResult {
  readonly status: TestResultStatus;
  /** What the build printed: untrusted text, truncated before it reaches a prompt. */
  readonly output: string;
  /** The counts from the test reports the run wrote; zero for each when it wrote none. */
  readonly counts: TestCounts;
}

/**
 * Runs the target repository's tests on one commit, in a clean checkout of it made for this run, so that
 * nothing outside the commit, such as a file git ignores, takes part (adapter: CheckoutTestRunner, with
 * DockerMavenTestRunner, or MavenTestRunner without a sandbox).
 *
 * - Errors: PermanentError when the build tool or its sandbox is missing or cannot run, or the commit
 *   cannot be checked out; TransientError when the sandbox does not answer in time; PermanentError when
 *   the run is stopped because the crew is stopping (INTERRUPTED). Failing tests are a FAILED result, not
 *   an error.
 * - Idempotent: it changes nothing but its own checkout, which it removes, so a repeat gives the same
 *   verdict.
 * - Timeout: the adapter's test timeout. Past it the run is stopped and the result is TIMED_OUT.
 */
export interface TestRunner {
  run(commit: string): Promise<TestResult>;
}
