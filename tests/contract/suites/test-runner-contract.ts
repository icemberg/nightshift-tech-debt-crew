import { describe, expect, it } from 'vitest';

import type { TestRunner } from '../../../src/domain/ports/test-runner.ts';
import { subjectPerTest, type ContractOptions, type ContractSubject } from './contract.ts';

export interface TestRunnerDriver {
  /** The target's tests end like this on every later run. */
  willReport(result: {
    readonly status: 'PASSED' | 'FAILED';
    readonly output: string;
  }): Promise<void>;
  /** A commit of the target to run the tests of. */
  commit(): Promise<string>;
}

export function testRunnerContract(
  name: string,
  create: () => Promise<ContractSubject<TestRunner, TestRunnerDriver>>,
  options: ContractOptions = {},
): void {
  describe(`${name} meets the TestRunner contract`, options, () => {
    const subject = subjectPerTest(create);

    it.each(['PASSED', 'FAILED'] as const)('reports %s with the build output', async (status) => {
      const { port, driver } = subject();
      const output = `Tests run: 3, verdict ${status}`;
      await driver.willReport({ status, output });

      const result = await port.run(await driver.commit());

      expect(result.status).toBe(status);
      expect(result.output).toContain(output);
    });

    it('gives the same verdict when run again', async () => {
      const { port, driver } = subject();
      await driver.willReport({ status: 'FAILED', output: 'Tests run: 3, Failures: 1' });
      const commit = await driver.commit();

      const first = await port.run(commit);

      expect((await port.run(commit)).status).toBe(first.status);
    });
  });
}
