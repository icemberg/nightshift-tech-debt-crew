export type TestResultStatus = 'PASSED' | 'FAILED' | 'TIMED_OUT';

export interface TestResult {
  readonly status: TestResultStatus;
  /** What the build printed: untrusted text, truncated before it reaches a prompt. */
  readonly output: string;
}

/**
 * Runs the target repository's tests on the checked-out branch (adapters: DockerMavenTestRunner, and
 * MavenTestRunner without a sandbox).
 *
 * - Errors: PermanentError when the build tool or its sandbox is missing or cannot run, TransientError when
 *   the sandbox does not answer in time, PermanentError when the run is stopped because the crew
 *   is stopping (INTERRUPTED). Failing tests are a FAILED result, not an error.
 * - Idempotent: it changes nothing but build output, so a repeat gives the same verdict.
 * - Timeout: the adapter's test timeout. Past it the run is stopped and the result is TIMED_OUT.
 */
export interface TestRunner {
  run(): Promise<TestResult>;
}
