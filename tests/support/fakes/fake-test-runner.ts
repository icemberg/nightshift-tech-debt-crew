import type { TestCounts, TestResult, TestRunner } from '../../../src/domain/ports/test-runner.ts';
import { settle } from './settle.ts';

/** What a run counts when a test does not say. */
export const DEFAULT_COUNTS: TestCounts = Object.freeze({ tests: 1, skipped: 0 });

/** A result to queue; DEFAULT_COUNTS when it has no counts. */
export type QueuedResult = Omit<TestResult, 'counts'> & { readonly counts?: TestCounts };

/**
 * Reports the results a test queues, in order; once they run out, the last one repeats. A commit given its
 * own result with `willReportFor` takes that one instead, as a base commit does.
 */
export class FakeTestRunner implements TestRunner {
  private readonly queued: TestResult[] = [];
  private readonly byCommit = new Map<string, TestResult>();
  private readonly ran: string[] = [];
  private last: TestResult = withCounts({ status: 'PASSED', output: 'Tests run: 1, Failures: 0' });

  public run(commit: string): Promise<TestResult> {
    return settle(() => {
      this.ran.push(commit);
      const own = this.byCommit.get(commit);
      if (own !== undefined) {
        return own;
      }
      this.last = this.queued.shift() ?? this.last;
      return this.last;
    });
  }

  public willReport(...results: QueuedResult[]): void {
    this.queued.push(...results.map(withCounts));
  }

  public willReportFor(commit: string, result: QueuedResult): void {
    this.byCommit.set(commit, withCounts(result));
  }

  public get runs(): number {
    return this.ran.length;
  }

  /** The commit of each run, in order. */
  public commits(): readonly string[] {
    return [...this.ran];
  }
}

function withCounts(result: QueuedResult): TestResult {
  return Object.freeze({ counts: DEFAULT_COUNTS, ...result });
}
