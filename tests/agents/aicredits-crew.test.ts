import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { rejectionOf } from '../contract/suites/contract.ts';
import { gateResultForCommit } from '../../src/domain/policies/gate-result.ts';
import { AICREDITS_MODEL, call, say } from '../support/agent-world.ts';
import {
  LOAD_OMEGA_TIMEOUT_MS,
  loadOmega,
  startIssueWorld,
  type IssueWorld,
  type IssueWorldOptions,
} from '../support/issue-world.ts';
import type { ScriptedTurn } from '../support/scripted-model-server.ts';
import {
  APP,
  APP_FIXED,
  analysis,
  aWorld,
  fixedTask,
  queueTask,
} from '../support/use-case-world.ts';

const FIX = call('fix_issue', { brief: 'Add a private constructor.' });
const VERIFY = call('verify_fix');
const DONE = say('Done.');
const NO_MONEY: ScriptedTurn = { httpError: 402 };
const GOOD_FIX = { edits: { [APP]: APP_FIXED } };
const BAD_FIX = { outcome: { status: 'FAILED', summary: 'it broke' } } as const;
const always = (): boolean => true;

describe('the runs of one issue on aicredits', () => {
  let crew: IssueWorld | undefined;

  beforeAll(loadOmega, LOAD_OMEGA_TIMEOUT_MS);

  afterEach(async () => {
    await crew?.close();
    crew = undefined;
  });

  async function start(
    turns: readonly ScriptedTurn[],
    options: IssueWorldOptions = {},
  ): Promise<IssueWorld> {
    const world = options.world ?? aWorld();
    if ((await world.ledger.all()).length === 0) {
      await queueTask(world);
    }
    world.gate.status = ({ sha }) => Promise.resolve(gateResultForCommit(sha, analysis(sha)));
    crew = await startIssueWorld(turns, { model: AICREDITS_MODEL, ...options, world });
    return crew;
  }

  async function taskOf({ world }: IssueWorld) {
    return world.ledger.get('AX-1');
  }

  async function spendOf({ world }: IssueWorld) {
    const events = await world.runLog.readAll();
    return events.filter(({ event }) => event === 'spend.recorded').map(({ data }) => data);
  }

  describe('once the wallet is empty', () => {
    it('park a task that was never tried, as it is', async () => {
      const target = await start([NO_MONEY]);

      expect(await target.issueRuns.work('AX-1', always)).toBe('PARKED');

      expect(await taskOf(target)).toMatchObject({ status: 'QUEUED', attempts: [] });
      expect(target.calls.stop).toBe('QUOTA_REACHED');
      expect(target.world.runLog.names()).toContain('task.parked');
      expect(target.server.requests()).toHaveLength(1);
    });

    it('finish verifying a paid fix without a model', async () => {
      const target = await start([FIX, DONE, NO_MONEY]);
      target.world.fixer.willRun(GOOD_FIX);

      expect(await target.issueRuns.work('AX-1', always)).toBe('DONE');

      expect((await taskOf(target))?.status).toBe('READY');
      expect(target.calls.stop).toBe('QUOTA_REACHED');
    });

    it('park a paid fix that then fails its tests, instead of asking a human', async () => {
      const world = aWorld();
      await fixedTask(world);
      world.testRunner.willReport({ status: 'FAILED', output: 'AppTest failed' });
      const target = await start([NO_MONEY], { world });

      expect(await target.issueRuns.work('AX-1', always)).toBe('PARKED');

      expect((await taskOf(target))?.status).toBe('RETRYABLE');
    });

    it('park a failed attempt that nobody could decide about', async () => {
      const target = await start([FIX, DONE, VERIFY, NO_MONEY]);
      target.world.fixer.willRun(BAD_FIX);

      expect(await target.issueRuns.work('AX-1', always)).toBe('PARKED');

      expect((await taskOf(target))?.status).toBe('RETRYABLE');
    });

    it('go on with a parked task when there is money again', async () => {
      const target = await start([NO_MONEY, FIX, DONE, VERIFY, DONE]);
      target.world.fixer.willRun(GOOD_FIX);

      expect(await target.issueRuns.work('AX-1', always)).toBe('PARKED');
      expect(await target.issueRuns.work('AX-1', always)).toBe('DONE');

      expect(await taskOf(target)).toMatchObject({ status: 'READY', attempts: [{}] });
    });
  });

  it('pause for a rate limit and go on in the same run, with one fix attempt', async () => {
    const limited: ScriptedTurn = { httpError: 429, headers: { 'Retry-After': '300' } };
    const target = await start([FIX, limited, DONE, VERIFY, DONE]);
    target.world.fixer.willRun(GOOD_FIX);

    expect(await target.issueRuns.work('AX-1', always)).toBe('DONE');

    expect(await taskOf(target)).toMatchObject({ status: 'READY', attempts: [{}] });
    expect(target.world.fixer.requests()).toHaveLength(1);
    expect(await target.store.list()).toHaveLength(2);
    const paused = (await target.world.runLog.readAll()).find(
      ({ event }) => event === 'rate_limit.waiting',
    );
    expect(paused).toMatchObject({ taskKey: 'AX-1', data: { waitMs: 300_000 } });
  });

  it.each([
    [400, 'MODEL_REQUEST_REFUSED', 1],
    [403, 'MODEL_REQUEST_REFUSED', 1],
    [413, 'MODEL_REQUEST_REFUSED', 1],
    [401, 'MODEL_KEY_REFUSED', 1],
    [503, 'MODEL_UNAVAILABLE', 1],
    [500, 'MODEL_HTTP_500', 1],
  ])('throw the error of HTTP %i: %s', async (httpError, code, requests) => {
    const target = await start(Array.from({ length: 3 }, () => ({ httpError })));

    expect(await rejectionOf(target.issueRuns.work('AX-1', always))).toMatchObject({ code });

    expect((await taskOf(target))?.status).toBe('QUEUED');
    expect(target.server.requests()).toHaveLength(requests);
    // aicredits does not charge for a request it refuses.
    expect(await spendOf(target)).toEqual([]);
  });

  it('never use the answer of another model', async () => {
    const headers = { 'X-Redirected-From': 'x/a', 'X-Model-Used': 'x/b' };
    const target = await start([{ ...FIX, headers }]);

    expect(await rejectionOf(target.issueRuns.work('AX-1', always))).toMatchObject({
      code: 'MODEL_SWAPPED',
    });

    expect(target.world.fixer.requests()).toEqual([]);
    const [spent, ...others] = await spendOf(target);
    expect(spent?.usd).toBeGreaterThan(0);
    expect(others).toEqual([]);
  });

  it('log the cost in rupees next to the estimate, only when aicredits names it', async () => {
    const usage = { input: 500, output: 100 };
    const headers = { 'X-AICredits-Cost-INR': '0.1642' };
    const target = await start([{ ...say('No.'), usage, headers }]);

    await target.issueRuns.work('AX-1', always);

    expect(await spendOf(target)).toMatchObject([{ usd: 0.0018, coveredUsd: 0, costInr: 0.1642 }]);
    await target.close();

    const without = await start([{ ...say('No.'), usage }]);
    await without.issueRuns.work('AX-1', always);
    expect((await spendOf(without))[0]).not.toHaveProperty('costInr');
  });

  it('count a try that timed out with the most it can have cost, next to the one that worked', async () => {
    const usage = { input: 500, output: 100 };
    let tries = 0;
    const target = await start([{ ...say('No.'), usage }], {
      fetch: (input, init) => {
        tries += 1;
        return tries === 1
          ? Promise.reject(new DOMException('too slow', 'TimeoutError'))
          : fetch(input, init);
      },
    });

    // The shift runs the step again.
    expect(await rejectionOf(target.issueRuns.work('AX-1', always))).toMatchObject({
      code: 'MODEL_TIMEOUT',
    });
    await target.issueRuns.work('AX-1', always);

    const spent = await spendOf(target);
    expect(spent).toMatchObject([{ outcome: 'unanswered' }, { outcome: 'completed', usd: 0.0018 }]);
    // 8,192 output tokens at 8 dollars a million, and the prompt.
    expect(spent[0]?.usd).toBeGreaterThan(0.0655);
    expect(new Set(spent.map(({ id }) => id)).size).toBe(2);
  });
});
