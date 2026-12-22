import { PermanentError } from '../domain/errors.ts';
import type { NoGamingViolation } from '../domain/policies/no-gaming-policy.ts';
import { testCountViolations } from '../domain/policies/test-weakening.ts';
import type { TestBaselines } from '../domain/ports/test-baselines.ts';
import type { TestCounts, TestRunner } from '../domain/ports/test-runner.ts';
import type { TaskStore } from './task-flow.ts';

/** Logged when the tests of a base commit ran for its counts. */
export const BASELINE_EVENT = 'verify.baseline';

export interface TestCountPorts extends TaskStore {
  readonly testRunner: TestRunner;
  readonly testBaselines: TestBaselines;
}

export interface CountedRun {
  readonly taskKey: string;
  /** The commit the fix was made on. */
  readonly base: string;
  readonly counts: TestCounts;
}

/**
 * Fewer tests, or more skipped ones, than on the commit the fix was made on: a fix can keep tests from
 * running without touching a test file. The counts of a base commit come from its own test run, once, and
 * are kept across nights.
 *
 * @throws PermanentError BASELINE_FAILED when the tests of the base commit do not pass.
 */
export async function fewerTestsThanBase(
  ports: TestCountPorts,
  run: CountedRun,
): Promise<readonly NoGamingViolation[]> {
  return testCountViolations(await baselineOf(ports, run), run.counts);
}

async function baselineOf(ports: TestCountPorts, run: CountedRun): Promise<TestCounts> {
  const { taskKey, base } = run;
  const saved = await ports.testBaselines.get(base);
  if (saved !== undefined) {
    return saved;
  }
  const { status, counts } = await ports.testRunner.run(base);
  const level = status === 'PASSED' ? 'info' : 'warn';
  const data = { commit: base, status, ...counts };
  await ports.runLog.append({ level, event: BASELINE_EVENT, taskKey, data });
  if (status !== 'PASSED') {
    // Such a run may have stopped early. Its counts would be too low, and let this and later fixes drop tests.
    const message = `The tests of the base commit ${base} ended ${status}, so nothing shows how many tests a fix must run`;
    throw new PermanentError('BASELINE_FAILED', message, { context: { base, status } });
  }
  await ports.testBaselines.save(base, counts);
  return counts;
}
