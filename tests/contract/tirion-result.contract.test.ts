import { describe, expect, it } from 'vitest';

import { tirionResultSchema } from '../../src/infrastructure/tirion/tirion-result.ts';
import { taskIn } from '../support/domain.ts';
import { FixedClock } from '../support/fakes/fixed-clock.ts';
import { InMemoryRunLog } from '../support/fakes/in-memory-run-log.ts';
import { ScriptedRunner } from '../support/scripted-runner.ts';
import { recordedResult, tirionFixer } from '../support/tirion.ts';
import { rejectionOf } from './suites/contract.ts';

// Results of real runs, and two edited by hand (tests/support/fixtures/tirion/README.md).

const REQUEST = { task: taskIn('FIXING'), brief: 'Fix it.' };

describe('recorded Tirion results', () => {
  it.each(['completed.json', 'not-started.json', 'refused.json', 'timed-out.json'])(
    '%s matches our schema',
    (name) => {
      const value: unknown = JSON.parse(recordedResult(name));

      expect(tirionResultSchema.safeParse(value).error).toBeUndefined();
    },
  );

  it.each([
    ['completed.json', 0, 'COMPLETED', 0.00351],
    ['refused.json', 0, 'REFUSED', 0.00306],
    ['timed-out.json', 143, 'TIMED_OUT', 0.003303],
  ] as const)('%s (exit %i) reads as %s with its cost', async (name, exitCode, status, usd) => {
    const runLog = new InMemoryRunLog(new FixedClock());
    const runner = new ScriptedRunner({ exitCode, stdout: recordedResult(name) });

    const outcome = await tirionFixer(runner, runLog).fix(REQUEST);

    expect(outcome.status).toBe(status);
    // The recorded runs were on a subscription that covered everything.
    expect((await runLog.readAll())[0]).toMatchObject({
      event: 'spend.recorded',
      data: { usd, coveredUsd: usd },
    });
  });

  it('not-started.json (exit 1) is an error that says why, and cost nothing', async () => {
    const runLog = new InMemoryRunLog(new FixedClock());
    const runner = new ScriptedRunner({ exitCode: 1, stdout: recordedResult('not-started.json') });

    const error = await rejectionOf(tirionFixer(runner, runLog).fix(REQUEST));

    expect(error).toMatchObject({
      name: 'PermanentError',
      code: 'TIRION_NOT_STARTED',
      message: expect.stringContaining('[provider_profiles.claude_code]') as unknown,
    });
    expect(runLog.names()).toEqual([]);
  });
});
