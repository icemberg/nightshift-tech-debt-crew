import type { TestResult, TestRunner } from '../../../src/domain/ports/test-runner.ts';
import { settle } from './settle.ts';

/** Reports the results a test queues, in order; once they run out, the last one repeats. */
export class FakeTestRunner implements TestRunner {
  private readonly queued: TestResult[] = [];
  private last: TestResult = Object.freeze({
    status: 'PASSED',
    output: 'Tests run: 1, Failures: 0',
  });
  private runCount = 0;

  public run(): Promise<TestResult> {
    return settle(() => {
      this.runCount += 1;
      this.last = this.queued.shift() ?? this.last;
      return this.last;
    });
  }

  public willReport(...results: TestResult[]): void {
    this.queued.push(...results.map((result) => Object.freeze({ ...result })));
  }

  public get runs(): number {
    return this.runCount;
  }
}
