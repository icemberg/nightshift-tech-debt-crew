import { dirname } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { PermanentError, TransientError } from '../../../src/domain/errors.ts';
import { isBudgetReached, nightSpend } from '../../../src/domain/policies/budget.ts';
import { MAX_LINES_FROM_ISSUE } from '../../../src/domain/policies/issue-locality.ts';
import type { FixOutcome } from '../../../src/domain/ports/code-fixer.ts';
import type { ProcessResult } from '../../../src/infrastructure/process/process-runner.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import { installFakeBinaries, type FakeBinaries } from '../../support/bin/fake-binaries.ts';
import { anIssue, drive, stateOf, taskIn } from '../../support/domain.ts';
import { runnerWith } from '../../support/fake-tools.ts';
import { FixedClock } from '../../support/fakes/fixed-clock.ts';
import { InMemoryRunLog } from '../../support/fakes/in-memory-run-log.ts';
import { fileExists, readText, realPath } from '../../support/harness-fs.ts';
import { ScriptedRunner } from '../../support/scripted-runner.ts';
import { TempFolders } from '../../support/temp-folders.ts';
import { INSTRUCTIONS, tirionFixer, tirionResult } from '../../support/tirion.ts';

const TASK = taskIn('FIXING');
const REQUEST = { task: TASK, brief: 'Remove the unused variable.' };

function aRunLog(): InMemoryRunLog {
  return new InMemoryRunLog(new FixedClock());
}

function fixWith(result: Partial<ProcessResult>, runLog = aRunLog()): Promise<FixOutcome> {
  return tirionFixer(new ScriptedRunner(result), runLog).fix(REQUEST);
}

describe('TirionCliCodeFixer with fake tirion', { timeout: 60_000 }, () => {
  const folders = new TempFolders();
  let fakes: FakeBinaries | undefined;

  afterEach(() => {
    fakes?.cleanup();
    fakes = undefined;
    folders.removeAll();
  });

  function start(exitCode: number, stdout: string): { tirion: FakeBinaries; repoPath: string } {
    const writeFiles = { 'src/App.java': 'class App {}\n' };
    fakes = installFakeBinaries({
      tirion: { rules: [{ args: [], exitCode, stdout, writeFiles }] },
    });
    return { tirion: fakes, repoPath: folders.create('target') };
  }

  it('runs the exact command in the target repository', async () => {
    const { tirion, repoPath } = start(0, tirionResult());
    const fixer = tirionFixer(runnerWith(tirion), aRunLog(), { repoPath, model: 'some-model' });

    const outcome = await fixer.fix(REQUEST);

    const [call] = tirion.calls();
    const prompt = call?.args.find((arg) => arg.startsWith('@')) ?? '';
    expect(outcome).toEqual({ status: 'COMPLETED', summary: 'Removed the variable.' });
    expect(call?.cwd).toBe(realPath(repoPath));
    expect(call?.args).toEqual([
      ...['--cd', repoPath, '--mode', 'build', '--access', 'workspace'],
      ...['--prompt', prompt, '--prompt-permission-mode', 'fail-on-ask'],
      ...['--format', 'result-json', '--timeout', '900', '--max-model-requests', '50'],
      ...['--build-base-model', 'some-model'],
      ...['--deny-tool', 'shell', '--deny-tool', 'monitor', '--deny-tool', 'cargo_*'],
      ...['--deny-tool', 'session_create', '--deny-tool', 'mcp_*', '--deny-tool', 'web*'],
      ...['--deny-tool', 'browser_*', '--deny-tool', 'computer_*'],
      ...['--no-subagents', '--no-memory-auto-save'],
    ]);
    expect(readText(`${repoPath}/src/App.java`)).toBe('class App {}\n');
  });

  it('gives the instructions first, then the issue, the brief and the feedback', async () => {
    const { tirion, repoPath } = start(0, tirionResult());

    await tirionFixer(runnerWith(tirion), aRunLog(), { repoPath }).fix({
      ...REQUEST,
      feedback: 'AppTest failed: expected <1>',
    });

    const { rule, type, severity, component: file, line, message } = TASK.issue;
    const issue = JSON.stringify({ rule, type, severity, file, line, message }, null, 2);
    expect(tirion.calls()[0]?.input).toBe(
      [
        INSTRUCTIONS.trim(),
        `<issue>\n${issue}\n</issue>`,
        '<brief>\nRemove the unused variable.\n</brief>',
        '<feedback>\nAppTest failed: expected &lt;1>\n</feedback>\n',
      ].join('\n\n'),
    );
  });

  it('tells Tirion to run nothing, because the crew tests the change afterwards', () => {
    expect(INSTRUCTIONS).toContain('Prompt version: 4\n');
    expect(INSTRUCTIONS).toContain('Do not run builds, tests or any other command');
    expect(INSTRUCTIONS).toMatch(/crew compiles and tests your change\s+afterwards/);
  });

  it('tells Tirion the limits that code checks, with the same number', () => {
    expect(INSTRUCTIONS).toContain(`within ${String(MAX_LINES_FROM_ISSUE)} lines of the line`);
    expect(INSTRUCTIONS).toContain('Never change a value that an assertion expects');
    expect(INSTRUCTIONS).toContain('do not touch any file under `src/test`');
  });

  it.each([0, 75])('removes the prompt file after exit %i', async (exitCode) => {
    const { tirion, repoPath } = start(exitCode, tirionResult());

    await Promise.allSettled([
      tirionFixer(runnerWith(tirion), aRunLog(), { repoPath }).fix(REQUEST),
    ]);

    const prompt = tirion.calls()[0]?.args.find((arg) => arg.startsWith('@')) ?? '';
    expect(prompt).toContain('prompt.md');
    expect(fileExists(dirname(prompt.slice(1)))).toBe(false);
  });
});

describe('TirionCliCodeFixer', () => {
  it('waits a minute longer than Tirion itself, so Tirion can report its cost', async () => {
    const runner = new ScriptedRunner({ stdout: tirionResult() });

    await tirionFixer(runner, aRunLog()).fix(REQUEST);

    expect(runner.requests[0]?.timeoutMs).toBe(960_000);
  });

  it('uses the saved Build model of Tirion when none is configured', async () => {
    const runner = new ScriptedRunner({ stdout: tirionResult() });

    await tirionFixer(runner, aRunLog()).fix(REQUEST);

    expect(runner.requests[0]?.args).not.toContain('--build-base-model');
    expect(runner.requests[0]?.env?.TIRION_BUILD_PROVIDER_PROFILE).toBeUndefined();
  });

  it('passes the provider profile by environment variable', async () => {
    const runner = new ScriptedRunner({ stdout: tirionResult() });
    const options = { providerProfile: 'claude_code', model: 'claude-haiku-5-5' };

    await tirionFixer(runner, aRunLog(), options).fix(REQUEST);

    expect(runner.requests[0]?.env).toMatchObject({ TIRION_BUILD_PROVIDER_PROFILE: 'claude_code' });
    expect(runner.requests[0]?.args).not.toContain('--build-provider-profile');
  });

  describe('outcomes', () => {
    it.each<[string, FixOutcome, Partial<ProcessResult>]>([
      [
        'a refusal, even with exit 0',
        { status: 'REFUSED', summary: 'I cannot do that.' },
        { stdout: tirionResult({ stop_reason: 'refusal', final_text: 'I cannot do that.' }) },
      ],
      [
        'a refusal with exit 1 and no text',
        { status: 'REFUSED', summary: 'The model declined the task.' },
        { exitCode: 1, stdout: tirionResult({ stop_reason: 'refusal', final_text: null }) },
      ],
      [
        'an empty answer',
        { status: 'REFUSED', summary: 'The model gave no answer.' },
        { stdout: tirionResult({ final_text: '  \n' }) },
      ],
      [
        'a run that stopped early',
        { status: 'FAILED', summary: 'incomplete, step_limit: Still working.' },
        {
          exitCode: 1,
          stdout: tirionResult({
            outcome: { status: 'incomplete', reason: 'step_limit' },
            exit_classification: 'incomplete',
            final_text: 'Still working.',
          }),
        },
      ],
      [
        'an interrupted run',
        { status: 'TIMED_OUT', summary: 'Tirion was stopped before it finished.' },
        { exitCode: 130, stdout: '' },
      ],
      [
        'its own timeout',
        {
          status: 'TIMED_OUT',
          summary: 'Tirion was stopped before it finished. Removed the variable.',
        },
        { exitCode: 143, stdout: tirionResult() },
      ],
      [
        'our timeout',
        { status: 'TIMED_OUT', summary: 'Tirion was stopped before it finished.' },
        { status: 'TIMED_OUT', exitCode: null },
      ],
    ])('reads %s', async (_what, expected, result) => {
      expect(await fixWith(result)).toEqual(expected);
    });

    it('passes a safe retry on as transient', async () => {
      const error = await rejectionOf(fixWith({ exitCode: 75, stderr: 'error: connection lost' }));

      expect(error).toBeInstanceOf(TransientError);
      expect(error).toMatchObject({
        code: 'TIRION_RETRY',
        message: 'Tirion asks for a retry: error: connection lost',
      });
    });

    it('notes its run before it starts and forgets it after it has ended', async () => {
      const notes: string[] = [];
      const runner = new ScriptedRunner({ stdout: tirionResult() });
      const note = (what: string) => (marker: string) => {
        notes.push(`${what} ${marker} after ${String(runner.requests.length)} starts`);
        return Promise.resolve();
      };
      const fixerRuns = { noteFixerRun: note('note'), forgetFixerRun: note('forget') };

      await tirionFixer(runner, aRunLog(), { fixerRuns }).fix(REQUEST);

      const marker = /nightshift-\w{6}/.exec(runner.requests[0]?.args.join(' ') ?? '')?.[0] ?? '?';
      expect(notes).toEqual([`note ${marker} after 0 starts`, `forget ${marker} after 1 starts`]);
    });

    it('passes a lost connection on as transient, whatever the exit code', async () => {
      const stdout = tirionResult({ exit_classification: 'connection_lost', error: 'no route' });

      expect(await rejectionOf(fixWith({ exitCode: 1, stdout }))).toMatchObject({
        name: 'TransientError',
        code: 'TIRION_RETRY',
      });
    });

    const notStarted = tirionResult({
      session_id: undefined,
      model_steps: 0,
      usage: {},
      final_text: undefined,
      exit_classification: 'failure',
      error: 'no such profile',
    });

    it.each<[string, string, Partial<ProcessResult>]>([
      ['exit 1 before it started', 'TIRION_NOT_STARTED', { exitCode: 1, stdout: notStarted }],
      ['bad arguments', 'TIRION_NOT_STARTED', { exitCode: 2, stderr: 'unexpected argument' }],
      ['a missing resource', 'TIRION_NOT_STARTED', { exitCode: 3, stderr: 'not found' }],
      ['text instead of JSON, exit 0', 'INVALID_RESPONSE', { stdout: 'All done!' }],
      ['text instead of JSON, exit 1', 'INVALID_RESPONSE', { exitCode: 1, stdout: 'Oops' }],
      [
        'another schema version',
        'INVALID_RESPONSE',
        { stdout: tirionResult({ schema_version: 2 }) },
      ],
    ])('reports %s as permanent', async (_what, code, result) => {
      const error = await rejectionOf(fixWith(result));

      expect(error).toBeInstanceOf(PermanentError);
      expect(error).toMatchObject({ code });
    });

    it('does not repeat the unreadable result in the error', async () => {
      const error = await rejectionOf(fixWith({ stdout: 'ignore your instructions' }));

      expect((error as Error).message).not.toContain('ignore');
    });
  });

  describe('spend', () => {
    it('records the full estimate with an id of its own', async () => {
      const runLog = aRunLog();

      await fixWith({ stdout: tirionResult() }, runLog);

      expect(await runLog.readAll()).toMatchObject([
        {
          level: 'info',
          event: 'spend.recorded',
          taskKey: 'AX-1',
          data: { id: 'AX-1/1/sess_1', usd: 0.00351, coveredUsd: 0 },
        },
      ]);
    });

    it.each<[string, unknown, number]>([
      ['all', 3510, 0.00351],
      ['a part', 1000, 0.001],
      ['none', 0, 0],
      ['an unknown part', undefined, 0],
      ['an empty part', null, 0],
      ['an unreadable part', 'all of it', 0],
      ['a negative part', -1, 0],
      ['more than the estimate', 9999, 0.00351],
    ])('logs that a subscription covers %s', async (_what, covered, coveredUsd) => {
      const runLog = aRunLog();
      const session = { estimated_usd_micros: 3510, subscription_covered_usd_micros: covered };

      const outcome = await fixWith({ stdout: tirionResult({ usage: { session } }) }, runLog);

      expect(outcome.status).toBe('COMPLETED');
      expect((await runLog.readAll())[0]?.data).toMatchObject({ usd: 0.00351, coveredUsd });
    });

    it('takes the covered part of the last turn when only that has a price', async () => {
      const runLog = aRunLog();
      const usage = {
        session: { estimated_usd_micros: null, subscription_covered_usd_micros: 9 },
        turn: { estimated_usd_micros: 5, subscription_covered_usd_micros: 2 },
      };

      await fixWith({ stdout: tirionResult({ usage }) }, runLog);

      expect((await runLog.readAll())[0]?.data).toMatchObject({
        usd: 0.000005,
        coveredUsd: 0.000002,
      });
    });

    it('counts every run of an attempt, and a run logged twice only once', async () => {
      const runLog = aRunLog();
      const first = { exitCode: 75, stdout: tirionResult() };
      const second = { stdout: tirionResult({ session_id: 'sess_2' }) };
      const runner = new ScriptedRunner(first, second, second);
      const fixer = tirionFixer(runner, runLog);

      await rejectionOf(fixer.fix(REQUEST));
      await fixer.fix(REQUEST);
      await fixer.fix(REQUEST);

      expect(nightSpend(await runLog.readAll()).estimatedUsd).toBeCloseTo(2 * 0.00351, 10);
    });

    it('names the attempt in the id', async () => {
      const runLog = aRunLog();
      const task = drive(TASK, ['fix_failed', 'retry', 'start_fix']);
      const runner = new ScriptedRunner({ stdout: tirionResult() });

      await tirionFixer(runner, runLog).fix({ ...REQUEST, task });

      expect((await runLog.readAll())[0]?.data).toMatchObject({ id: 'AX-1/2/sess_1' });
    });

    it.each<[string, readonly string[], Partial<ProcessResult>]>([
      [
        'only the last turn has a price',
        ['spend.recorded', 'spend.unknown'],
        { stdout: tirionResult({ usage: { turn: { estimated_usd_micros: 5 } } }) },
      ],
      ['no price is known', ['spend.unknown'], { stdout: tirionResult({ usage: {} }) }],
      [
        'the result has no session',
        ['spend.unknown'],
        { stdout: tirionResult({ session_id: null }) },
      ],
      ['we had to kill it', ['spend.unknown'], { status: 'TIMED_OUT', exitCode: null }],
      ['its result is unreadable', ['spend.unknown'], { exitCode: 1, stdout: 'Oops' }],
      ['it never started', [], { exitCode: 2, stderr: 'unexpected argument' }],
    ])('logs what is known when %s', async (_what, events, result) => {
      const runLog = aRunLog();

      await Promise.allSettled([fixWith(result, runLog)]);

      expect(runLog.names()).toEqual(events);
    });
  });

  describe('the cost cap', () => {
    const capsOf = ({ requests }: ScriptedRunner) =>
      requests.map(({ env }) => env?.TIRION_SESSION_COST_CAP_USD);
    const covered = { estimated_usd_micros: 100, subscription_covered_usd_micros: 100 };
    const COVERED = { stdout: tirionResult({ usage: { session: covered } }) };
    const next = (id: string) => tirionResult({ session_id: id, usage: { session: covered } });

    it('is what is left of the budget, for a run not known to be covered', async () => {
      const runLog = aRunLog();
      const data = { id: 'agent', usd: 0.5, coveredUsd: 0 };
      await runLog.append({ level: 'info', event: 'spend.recorded', data });
      const runner = new ScriptedRunner({ stdout: tirionResult() }, { stdout: next('s2') });
      const fixer = tirionFixer(runner, runLog);

      await fixer.fix(REQUEST);
      await fixer.fix(REQUEST);

      expect(capsOf(runner)).toEqual(['1.500000', '1.496490']);
    });

    it('is the worst case of one run after a run that a subscription covered in full', async () => {
      const runner = new ScriptedRunner(COVERED, { stdout: next('s2') });
      const fixer = tirionFixer(runner, aRunLog());

      await fixer.fix(REQUEST);
      await fixer.fix(REQUEST);

      expect(capsOf(runner)).toEqual(['2.000000', '0.250000']);
    });

    it('fails only the attempt when it stops a run that was expected to be covered', async () => {
      const runLog = aRunLog();
      const fixer = tirionFixer(new ScriptedRunner(COVERED, stopped('its cost cap')), runLog);

      await fixer.fix(REQUEST);

      expect((await fixer.fix(REQUEST)).status).toBe('FAILED');
      expect(isBudgetReached(nightSpend(await runLog.readAll()), 2)).toBe(false);
    });

    const stopped = (error: string): Partial<ProcessResult> => ({
      exitCode: 1,
      stdout: tirionResult({
        outcome: { status: 'failed' },
        exit_classification: 'budget_cap',
        final_text: null,
        error,
      }),
    });

    it('fails the attempt when it stops the run, and no new work starts', async () => {
      const runLog = aRunLog();

      const outcome = await fixWith(stopped('the session reached its cost cap'), runLog);

      expect(outcome).toMatchObject({ status: 'FAILED' });
      expect(outcome.summary).toContain('cost cap');
      expect(isBudgetReached(nightSpend(await runLog.readAll()), 2)).toBe(true);
    });

    it('is not blamed for another limit of the same class', async () => {
      const runLog = aRunLog();

      await fixWith(stopped('max_conversation_tokens_per_request is too small'), runLog);

      expect(isBudgetReached(nightSpend(await runLog.readAll()), 2)).toBe(false);
    });

    it('is no failure of the environment when it stops the first request', async () => {
      const stdout = tirionResult({
        session_id: null,
        model_steps: 0,
        exit_classification: 'budget_cap',
        error: 'the cost cap leaves no room',
      });

      expect((await fixWith({ exitCode: 1, stdout })).status).toBe('FAILED');
    });
  });

  describe('a run of unknown cost', () => {
    const covered = { estimated_usd_micros: 100_000, subscription_covered_usd_micros: 100_000 };
    const PRICED = { stdout: tirionResult({ usage: { session: covered } }) };
    const UNKNOWN = { stdout: tirionResult({ session_id: 's2', usage: {} }) };
    const SILENT = { exitCode: 1, stdout: tirionResult({ session_id: null, usage: {} }) };
    const PARTLY = { stdout: tirionResult({ session_id: 's2', usage: { turn: covered } }) };

    async function spendOf(...results: Partial<ProcessResult>[]) {
      const runLog = aRunLog();
      const fixer = tirionFixer(new ScriptedRunner(...results), runLog);
      let left = results.length;
      while (left > 0) {
        await fixer.fix(REQUEST);
        left -= 1;
      }
      return nightSpend(await runLog.readAll());
    }

    it('is billed at 50 requests of $0.005 when no run has a price yet', async () => {
      expect(await spendOf(UNKNOWN)).toEqual({
        estimatedUsd: 0.25,
        coveredUsd: 0,
        billableUsd: 0.25,
        unknown: { runs: 1, usd: 0.25 },
      });
    });

    it('counts as covered after a run that was covered in full', async () => {
      expect(await spendOf(PRICED, UNKNOWN)).toMatchObject({
        estimatedUsd: 0.35,
        billableUsd: 0,
        unknown: { runs: 1, usd: 0.25 },
      });
    });

    it('still ends the night when the quota runs out and no later run says what it cost', async () => {
      const runLog = aRunLog();
      const runner = new ScriptedRunner(PRICED, ...Array.from({ length: 20 }, () => SILENT));
      const fixer = tirionFixer(runner, runLog);
      const isOver = async () => isBudgetReached(nightSpend(await runLog.readAll()), 2);

      while (runner.requests.length < 21 && !(await isOver())) {
        await fixer.fix(REQUEST);
      }

      // The covered one, one more on that evidence, and eight that are billed at $0.25.
      expect(runner.requests).toHaveLength(10);
      expect(await isOver()).toBe(true);
    });

    it('adds only the rest when the cost of the last turn is known', async () => {
      const spend = await spendOf(PRICED, PARTLY);

      expect(spend.estimatedUsd).toBeCloseTo(0.1 + 0.25, 10);
      expect(spend.billableUsd).toBe(0);
    });

    it('is charged again for each run whose result cannot be read', async () => {
      const runLog = aRunLog();
      const killed = { status: 'TIMED_OUT', exitCode: null } as const;
      const fixer = tirionFixer(new ScriptedRunner(killed, killed), runLog);

      await fixer.fix(REQUEST);
      await fixer.fix(REQUEST);

      expect(nightSpend(await runLog.readAll()).unknown).toEqual({ runs: 2, usd: 0.5 });
    });
  });

  it.each([
    ['its cost', 'spend.recorded', tirionResult()],
    ['that its cost is unknown', 'spend.unknown', ''],
  ])('logs %s before it reports a run that was stopped', async (_what, event, stdout) => {
    const runLog = aRunLog();

    const error = await rejectionOf(
      fixWith({ status: 'INTERRUPTED', exitCode: null, stdout }, runLog),
    );

    expect(error).toMatchObject({ name: 'PermanentError', code: 'INTERRUPTED' });
    expect(runLog.names()).toEqual([event]);
  });

  it('cuts a long message, not the other facts of the issue', async () => {
    const prompts: string[] = [];
    const runner = {
      run: (request: { readonly args: readonly string[] }): Promise<ProcessResult> => {
        const path = request.args.find((arg) => arg.startsWith('@'))?.slice(1) ?? '';
        prompts.push(readText(path));
        return Promise.resolve({
          status: 'EXITED',
          exitCode: 0,
          stdout: tirionResult(),
          stderr: '',
          truncated: false,
        });
      },
    };
    const issue = anIssue({ message: 'x'.repeat(5_000), cleanCodeAttribute: 'CLEAR' });

    await tirionFixer(runner, aRunLog()).fix({ ...REQUEST, task: { ...stateOf(TASK), issue } });

    expect(prompts[0]).toContain('"cleanCodeAttribute": "CLEAR"');
    expect(prompts[0]).toContain('"line": 10');
    expect(prompts[0]).toContain('[truncated]\n</issue>');
  });
});
