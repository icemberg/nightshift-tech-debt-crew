import { describe, expect, it } from 'vitest';

import { TransientError } from '../../../src/domain/errors.ts';
import type { CodeFixer, FixOutcome } from '../../../src/domain/ports/code-fixer.ts';
import { taskIn } from '../../support/domain.ts';
import {
  rejectionOf,
  subjectPerTest,
  type ContractOptions,
  type ContractSubject,
} from './contract.ts';

export interface CodeFixerDriver {
  /** The next run ends with this outcome. */
  willReturn(outcome: FixOutcome): Promise<void>;
  /** The next run asks for a retry (Tirion exit 75). */
  willFailTransiently(): Promise<void>;
  /** The text the fixer was given on each run, brief and feedback included. */
  promptsSeen(): Promise<readonly string[]>;
}

const TASK = taskIn('FIXING');
const BRIEF = 'Add a private constructor to App.';
const FEEDBACK = 'AppTest.creates failed: expected 2 but was 1.';

export function codeFixerContract(
  name: string,
  create: () => Promise<ContractSubject<CodeFixer, CodeFixerDriver>>,
  options: ContractOptions = {},
): void {
  describe(`${name} meets the CodeFixer contract`, options, () => {
    const subject = subjectPerTest(create);

    it.each(['COMPLETED', 'FAILED', 'TIMED_OUT', 'REFUSED'] as const)(
      'returns a %s outcome',
      async (status) => {
        const { port, driver } = subject();
        await driver.willReturn({ status, summary: `summary for ${status}` });

        const outcome = await port.fix({ task: TASK, brief: BRIEF });

        expect(outcome.status).toBe(status);
        expect(outcome.summary).toContain(`summary for ${status}`);
      },
    );

    it('gives the fixer the brief and the feedback', async () => {
      const { port, driver } = subject();
      await driver.willReturn({ status: 'COMPLETED', summary: 'done' });

      await port.fix({ task: TASK, brief: BRIEF, feedback: FEEDBACK });

      const prompts = await driver.promptsSeen();
      expect(prompts).toHaveLength(1);
      expect(prompts.at(0)).toContain(BRIEF);
      expect(prompts.at(0)).toContain(FEEDBACK);
    });

    it('passes a retry request on as a TransientError', async () => {
      const { port, driver } = subject();
      await driver.willFailTransiently();

      expect(await rejectionOf(port.fix({ task: TASK, brief: BRIEF }))).toBeInstanceOf(
        TransientError,
      );
    });
  });
}
