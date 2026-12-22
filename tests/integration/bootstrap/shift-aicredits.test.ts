import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { readGitHub } from '../../support/bin/fake-github.ts';
import { CLI_NIGHT, CliWorld } from '../../support/cli-world.ts';
import { AICREDITS_ENV } from '../../support/config-env.ts';
import { fileExists, readText } from '../../support/harness-fs.ts';
import { honestCrew, readRequest } from '../../support/honest-crew.ts';
import type { ScriptedTurn } from '../../support/scripted-model-server.ts';
import { anApiIssue } from '../../support/sonar.ts';
import { tirionResult } from '../../support/tirion.ts';
import { APP, APP_FIXED } from '../../support/use-case-world.ts';

/** The error aicredits gives to this call, or undefined to let the honest crew answer. */
type Trouble = (agent: string, toolResults: number) => ScriptedTurn | undefined;

describe('a night on aicredits', { timeout: 180_000 }, () => {
  let world: CliWorld | undefined;
  let trouble: Trouble = () => undefined;

  afterEach(async () => {
    await world?.close();
    world = undefined;
    trouble = () => undefined;
  });

  async function aNight(): Promise<CliWorld> {
    world = await CliWorld.create(AICREDITS_ENV, (body) => {
      const { agent, results } = readRequest(body);
      return trouble(agent, results.length) ?? honestCrew(body);
    });
    const writeFiles = { [APP]: APP_FIXED };
    world.fakes.setScenario('tirion', {
      rules: [{ args: [], exitCode: 0, stdout: tirionResult(), writeFiles }],
    });
    world.sonar.setIssues([anApiIssue({ key: 'AX-1' }), anApiIssue({ key: 'AX-2' })]);
    world.passEveryGate();
    return world;
  }

  const reportPath = (target: CliWorld): string =>
    join(target.runsDir, CLI_NIGHT, 'morning-report.md');

  async function statuses(target: CliWorld): Promise<readonly string[]> {
    return (await target.crew().ledger.all()).map(({ status }) => status);
  }

  function tirionRuns(target: CliWorld): number {
    return target.fakes.calls().filter(({ bin }) => bin === 'tirion').length;
  }

  async function finishesOnASecondShift(target: CliWorld): Promise<void> {
    trouble = () => undefined;
    const { exitCode, text } = await target.run(['shift']);

    expect(text).toContain('The shift is over');
    expect(exitCode).toBe(0);
    expect(await statuses(target)).toEqual(['READY', 'READY']);
    expect(readGitHub(target.fakes.dir).pullRequests).toHaveLength(2);
    expect(tirionRuns(target)).toBe(2);
  }

  it('stops early at an empty wallet before a fix, writes the report and can go on the same night', async () => {
    const target = await aNight();
    trouble = (agent) => (agent === 'Scout' ? undefined : { httpError: 402 });

    const { exitCode, text } = await target.run(['shift']);

    expect(exitCode).toBe(0);
    expect(text).toContain('The shift stopped early: the aicredits wallet is empty');
    expect(await statuses(target)).toEqual(['QUEUED', 'QUEUED']);
    expect(tirionRuns(target)).toBe(0);
    expect(readText(reportPath(target))).toContain('| QUEUED | 2 |');
    await finishesOnASecondShift(target);
  });

  it('still verifies a fix it has paid for when the wallet is then empty', async () => {
    const target = await aNight();
    trouble = (agent) =>
      agent === 'Verifier' || agent === 'Reporter' ? { httpError: 402 } : undefined;

    const { exitCode } = await target.run(['shift']);

    expect(exitCode).toBe(0);
    expect(await statuses(target)).toEqual(['READY', 'QUEUED']);
    expect(readText(reportPath(target))).toContain('| READY | 1 |');
    await finishesOnASecondShift(target);
  });

  it('queues nothing when the wallet is empty before the Scout has chosen', async () => {
    const target = await aNight();
    trouble = () => ({ httpError: 402 });

    const { exitCode } = await target.run(['shift']);

    expect(exitCode).toBe(0);
    expect(await statuses(target)).toEqual([]);
    expect(fileExists(reportPath(target))).toBe(true);
    await finishesOnASecondShift(target);
  });

  it('stops at once at a refused key, with the task as it was, and goes on with a good one', async () => {
    const target = await aNight();
    trouble = (agent) => (agent === 'Fixer' ? { httpError: 401 } : undefined);

    const { exitCode, text } = await target.run(['shift']);

    expect(exitCode).toBe(1);
    expect(text).toContain('Failed (MODEL_KEY_REFUSED): aicredits refused AICREDITS_API_KEY');
    expect(await statuses(target)).toEqual(['QUEUED', 'QUEUED']);
    expect(fileExists(reportPath(target))).toBe(false);
    await finishesOnASecondShift(target);
  });

  it('pauses for a long rate limit, then goes on with the same task and its one fix', async () => {
    const target = await aNight();
    let limited = 5;
    trouble = (agent, toolResults) => {
      if (agent !== 'Fixer' || toolResults !== 1 || limited === 0) {
        return undefined;
      }
      limited -= 1;
      return { httpError: 429, headers: { 'X-RateLimit-Reset': '45', 'X-Request-Id': 'req-9' } };
    };

    // More pauses in a row than the circuit breaker would take failures.
    const { exitCode } = await target.run(['shift'], { MAX_CONSECUTIVE_FAILURES: '1' });

    expect(exitCode).toBe(0);
    expect(await statuses(target)).toEqual(['READY', 'READY']);
    expect(tirionRuns(target)).toBe(2);
    const paused = (await target.crew().runLog.readAll()).filter(
      ({ event }) => event === 'rate_limit.waiting',
    );
    expect(paused).toHaveLength(5);
    expect(paused[0]).toMatchObject({
      taskKey: 'AX-1',
      data: { waitMs: 45_000, requestId: 'req-9' },
    });
  });

  it('ends and reports when a rate limit lasts longer than the night', async () => {
    const target = await aNight();
    trouble = (agent) =>
      agent === 'Scout' ? undefined : { httpError: 429, headers: { 'Retry-After': '90000' } };

    const { exitCode, text } = await target.run(['shift']);

    expect(exitCode).toBe(0);
    expect(text).toContain('a service asked to wait past SHIFT_END_TIME');
    expect(await statuses(target)).toEqual(['QUEUED', 'QUEUED']);
    expect(fileExists(reportPath(target))).toBe(true);
  });

  it('sends a task to a human when aicredits refuses its request, and the night goes on', async () => {
    const target = await aNight();
    let refusals = 1;
    trouble = (agent) => {
      refusals -= agent === 'Fixer' ? 1 : 0;
      return agent === 'Fixer' && refusals >= 0 ? { httpError: 403 } : undefined;
    };

    const { exitCode } = await target.run(['shift']);

    expect(exitCode).toBe(0);
    expect(await statuses(target)).toEqual(['NEEDS_HUMAN', 'READY']);
  });
});
