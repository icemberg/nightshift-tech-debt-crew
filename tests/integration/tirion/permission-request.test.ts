import { dirname } from 'node:path';

import { describe, expect, it } from 'vitest';

import { FixIssue } from '../../../src/application/use-cases/fix-issue.ts';
import type { CodeFixer, FixRequest } from '../../../src/domain/ports/code-fixer.ts';
import type { ProcessResult } from '../../../src/infrastructure/process/process-runner.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import { taskIn } from '../../support/domain.ts';
import { FixedClock } from '../../support/fakes/fixed-clock.ts';
import { InMemoryRunLog } from '../../support/fakes/in-memory-run-log.ts';
import { fileExists } from '../../support/harness-fs.ts';
import { ScriptedRunner } from '../../support/scripted-runner.ts';
import {
  ExportingRunner,
  exportAsking,
  exportPathOf,
  permissionFailure,
  recordedResult,
  tirionFixer,
  tirionResult,
} from '../../support/tirion.ts';
import {
  APP,
  APP_FIXED,
  APP_SOURCE,
  FIX_DEFAULTS,
  aWorld,
  queueTask,
} from '../../support/use-case-world.ts';

const REQUEST = { task: taskIn('FIXING'), brief: 'Remove the unused variable.' };
const ASKED_FOR_SHELL = { status: 'FAILED', summary: 'tirion asked for permission: shell' };
const UNKNOWN_TOOL = 'tirion asked for permission: unknown tool (session sess_1)';

function aRunLog(): InMemoryRunLog {
  return new InMemoryRunLog(new FixedClock());
}

describe('a Tirion run that asked for permission', () => {
  it('fails with the tool named in the recorded session, and nothing else', async () => {
    const runner = new ExportingRunner(
      recordedResult('session-export.json'),
      permissionFailure(),
      {},
    );

    const outcome = await tirionFixer(runner, aRunLog()).fix(REQUEST);

    expect(outcome).toEqual(ASKED_FOR_SHELL);
  });

  it('exports the session to a temp file of its own and removes it', async () => {
    const runner = new ExportingRunner(exportAsking('shell'), permissionFailure(), {});

    await tirionFixer(runner, aRunLog()).fix(REQUEST);

    const request = runner.requests[1]!;
    const path = exportPathOf(request) ?? '';
    expect(request).toMatchObject({
      command: 'tirion',
      args: ['sessions', 'export', 'sess_1', '--output', path],
      cwd: '/repo',
      timeoutMs: 60_000,
    });
    expect(path).toContain('session.json');
    expect(fileExists(dirname(path))).toBe(false);
  });

  it.each<[string, Partial<ProcessResult>]>([
    [
      'the reason is fail_on_ask',
      permissionFailure({
        outcome: { status: 'incomplete', reason: 'fail_on_ask' },
        exit_classification: 'incomplete',
      }),
    ],
    [
      'a request was denied, though the run went on and exited 0',
      { stdout: tirionResult({ permissions: { denied: 1 } }) },
    ],
  ])('fails when %s', async (_what, result) => {
    const runner = new ExportingRunner(exportAsking('shell'), result, {});

    expect(await tirionFixer(runner, aRunLog()).fix(REQUEST)).toEqual(ASKED_FOR_SHELL);
  });

  it.each([
    ['the last request when there are several', exportAsking('web_fetch', 'shell')],
    [
      'the last denied tool when no request was recorded',
      JSON.stringify({
        events: [
          {
            kind: 'tool_result',
            payload: { tool_result: { tool_name: 'shell', status: 'Denied' } },
          },
          {
            kind: 'tool_result',
            payload: { tool_result: { tool_name: 'grep', status: 'Success' } },
          },
          { kind: 'cancelled' },
        ],
      }),
    ],
  ])('names %s', async (_what, exported) => {
    const runner = new ExportingRunner(exported, permissionFailure(), {});

    expect(await tirionFixer(runner, aRunLog()).fix(REQUEST)).toEqual(ASKED_FOR_SHELL);
  });

  it.each<[string, string, Partial<ProcessResult>]>([
    ['fails', exportAsking('shell'), { exitCode: 1, stderr: 'no such session' }],
    ['times out', exportAsking('shell'), { status: 'TIMED_OUT', exitCode: null }],
    ['is not JSON', 'Exported.', {}],
    ['has no events', '{}', {}],
    ['names no tool', exportAsking(), {}],
  ])('names the session when the export %s', async (_what, exported, result) => {
    const runner = new ExportingRunner(exported, permissionFailure(), result);

    const outcome = await tirionFixer(runner, aRunLog()).fix(REQUEST);

    expect(outcome).toEqual({ status: 'FAILED', summary: UNKNOWN_TOOL });
  });

  it('names the session when the export wrote no file', async () => {
    const runner = new ScriptedRunner(permissionFailure(), {});

    const outcome = await tirionFixer(runner, aRunLog()).fix(REQUEST);

    expect(outcome).toEqual({ status: 'FAILED', summary: UNKNOWN_TOOL });
  });

  it.each([
    ['is missing', null],
    ['looks like a flag', '--help'],
  ])('exports nothing when the session id %s', async (_what, session_id) => {
    const runner = new ScriptedRunner(permissionFailure({ session_id }));

    const outcome = await tirionFixer(runner, aRunLog()).fix(REQUEST);

    expect(outcome).toEqual({
      status: 'FAILED',
      summary: 'tirion asked for permission: unknown tool (no session id)',
    });
    expect(runner.requests).toHaveLength(1);
  });

  it('exports nothing after a run that asked for nothing', async () => {
    const runner = new ScriptedRunner({
      stdout: tirionResult({ permissions: { mode: 'fail-on-ask', denied: 0 } }),
    });

    const outcome = await tirionFixer(runner, aRunLog()).fix(REQUEST);

    expect(outcome.status).toBe('COMPLETED');
    expect(runner.requests).toHaveLength(1);
  });

  it('logs the cost of the failed run once', async () => {
    const runLog = aRunLog();
    const runner = new ExportingRunner(exportAsking('shell'), permissionFailure(), {});

    await tirionFixer(runner, runLog).fix(REQUEST);

    expect(runLog.names()).toEqual(['spend.recorded']);
  });

  it('ends as interrupted when the crew stops during the export', async () => {
    const stopped = { status: 'INTERRUPTED', exitCode: null } as const;
    const runner = new ExportingRunner(exportAsking('shell'), permissionFailure(), stopped);

    const error = await rejectionOf(tirionFixer(runner, aRunLog()).fix(REQUEST));

    expect(error).toMatchObject({ name: 'PermanentError', code: 'INTERRUPTED' });
  });

  it('has its edit reset, and gives the next attempt the exact reason', async () => {
    const world = aWorld();
    await queueTask(world);
    const runner = new ExportingRunner(
      exportAsking('shell'),
      permissionFailure(),
      {},
      { stdout: tirionResult() },
    );
    const tirion = tirionFixer(runner, world.runLog);
    const requests: FixRequest[] = [];
    const fixer: CodeFixer = {
      fix: (request) => {
        requests.push(request);
        world.workspace.edit({ [APP]: APP_FIXED });
        return tirion.fix(request);
      },
    };
    const useCase = new FixIssue({ ...world, fixer }, FIX_DEFAULTS);

    const first = await useCase.execute({ key: 'AX-1', brief: 'Fix it.', attempt: 1 });
    const afterFirst = world.workspace.readFile(APP);
    const second = await useCase.execute({ key: 'AX-1', brief: 'Fix it.', attempt: 2 });

    const reason = 'The fixer ended FAILED: tirion asked for permission: shell';
    expect(first).toMatchObject({ status: 'RETRYABLE', outcome: 'FAILED', reason });
    expect(afterFirst).toBe(APP_SOURCE);
    expect(requests[1]?.feedback).toBe(reason);
    expect(second.status).toBe('FIXED');
  });
});
