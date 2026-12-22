import { spawn } from 'node:child_process';
import { once } from 'node:events';

import { afterEach, describe, expect, it } from 'vitest';

import {
  endLeftoverRun,
  type ListProcesses,
  type RunningProcess,
} from '../../../src/infrastructure/process/leftover-runs.ts';
import { ProcessRunner } from '../../../src/infrastructure/process/process-runner.ts';
import { isRunning, killWithGroup } from '../../../src/infrastructure/process/process-tree.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import { ScriptedRunner } from '../../support/scripted-runner.ts';

const MARKER = 'nightshift-Ab12Cd';
const SLEEP = 'setTimeout(() => undefined, 60000)';

describe('killWithGroup, for Linux', () => {
  /** Says what was killed. Each pid in `errors` fails with that code instead. */
  function killing(errors: Readonly<Record<string, string>>) {
    const killed: number[] = [];
    const codes = new Map(Object.entries(errors));
    const kill = (pid: number): void => {
      const code = codes.get(String(pid));
      if (code !== undefined) {
        throw Object.assign(new Error(code), { code });
      }
      killed.push(pid);
    };
    return { killed, kill };
  }

  it.each([
    ['both the group and the process', {}, [-7, 7], true],
    ['the process when it leads no group', { '-7': 'ESRCH' }, [7], true],
    ['nothing when both are gone', { '-7': 'ESRCH', '7': 'ESRCH' }, [], true],
    ['nothing of another user, and says so', { '-7': 'EPERM', '7': 'EPERM' }, [], false],
  ])('kills %s', (_what, errors, expected, isOurs) => {
    const { killed, kill } = killing(errors);

    expect(killWithGroup(7, kill)).toBe(isOurs);
    expect(killed).toEqual(expected);
  });

  it('hides no other error', () => {
    expect(() => killWithGroup(7, killing({ '7': 'EINVAL' }).kill)).toThrow('EINVAL');
  });
});

describe('endLeftoverRun', { timeout: 60_000 }, () => {
  const started: ReturnType<typeof spawn>[] = [];

  afterEach(() => {
    started.splice(0).forEach((child) => child.kill('SIGKILL'));
  });

  /** A process with this path on its command line, in a group of its own as ProcessRunner starts it. */
  async function aProcessWith(path: string, detached = process.platform !== 'win32') {
    const child = spawn(process.execPath, ['-e', SLEEP, path], { detached, stdio: 'ignore' });
    started.push(child);
    await once(child, 'spawn');
    return child;
  }

  it('ends the process that holds the marker, and no other', async () => {
    const runner = new ProcessRunner({ env: process.env });
    const leftover = await aProcessWith(`@/tmp/${MARKER}/prompt.md`);
    const other = await aProcessWith(`@/tmp/${MARKER}x/prompt.md`);
    const ended = once(leftover, 'exit');

    expect(await endLeftoverRun(runner, MARKER)).toBe(true);

    await ended;
    expect([other.exitCode, other.signalCode]).toEqual([null, null]);
  });

  it.skipIf(process.platform === 'win32')('ends one that leads no group of its own', async () => {
    const runner = new ProcessRunner({ env: process.env });
    const leftover = await aProcessWith(`@/tmp/${MARKER}/prompt.md`, false);
    const ended = once(leftover, 'exit');

    expect(await endLeftoverRun(runner, MARKER)).toBe(true);

    await ended;
  });

  // On a busy machine one listing takes many seconds, so there must never be a loop of them.
  describe('lists the processes', () => {
    const PATH = `@/tmp/${MARKER}/prompt.md`;

    /** Gives these listings one after the other, the last one again and again, and counts them. */
    function listings(...results: (() => readonly RunningProcess[])[]) {
      const counted = { count: 0 };
      const list: ListProcesses = () => {
        const result = results[Math.min(counted.count, results.length - 1)];
        counted.count += 1;
        return Promise.resolve(result?.() ?? []);
      };
      return { counted, list };
    }

    const end = (list: ListProcesses) => endLeftoverRun(new ScriptedRunner(), MARKER, list);

    it('once when there is nothing to end', async () => {
      const { counted, list } = listings(() => [{ pid: process.pid, commandLine: 'node' }]);

      expect(await end(list)).toBe(false);
      expect(counted.count).toBe(1);
    });

    it('twice when it ends something: the second time only once that is gone', async () => {
      const { pid = 0 } = await aProcessWith(PATH);
      let ranAtSecond: boolean | undefined;
      const { counted, list } = listings(
        () => [{ pid, commandLine: PATH }],
        () => {
          ranAtSecond = isRunning(pid);
          return [];
        },
      );

      expect(await end(list)).toBe(true);
      expect(ranAtSecond).toBe(false);
      expect(counted.count).toBe(2);
    });

    it('twice, and no more, when a process with the marker is still there', async () => {
      const { pid = 0 } = await aProcessWith(PATH);
      const { counted, list } = listings(() => [{ pid, commandLine: PATH }]);

      expect(await rejectionOf(end(list))).toMatchObject({
        code: 'LEFTOVER_STILL_RUNS',
        context: { marker: MARKER },
      });
      expect(counted.count).toBe(2);
    });

    it('and finds one that started after the first listing', async () => {
      const first = await aProcessWith(PATH);
      const late = await aProcessWith(PATH);
      const { counted, list } = listings(
        () => [{ pid: first.pid ?? 0, commandLine: PATH }],
        () => [{ pid: late.pid ?? 0, commandLine: PATH }],
      );

      expect(await rejectionOf(end(list))).toMatchObject({ code: 'LEFTOVER_STILL_RUNS' });
      expect(counted.count).toBe(2);
    });
  });

  it('has nothing to do when the run is gone', async () => {
    const runner = new ProcessRunner({ env: process.env });

    expect(await endLeftoverRun(runner, 'nightshift-Zz99Zz')).toBe(false);
  });

  it.each(['', 'node', 'nightshift-', 'nightshift-*'])(
    'never looks for %j, which other programs could hold too',
    async (marker) => {
      const runner = new ScriptedRunner();

      expect(await rejectionOf(endLeftoverRun(runner, marker))).toMatchObject({
        code: 'UNSAFE_MARKER',
      });
      expect(runner.requests).toEqual([]);
    },
  );

  it.runIf(process.platform === 'win32')('fails when Windows lists no processes', async () => {
    const runner = new ScriptedRunner({ exitCode: 1, stderr: 'Access denied' });

    expect(await rejectionOf(endLeftoverRun(runner, MARKER))).toMatchObject({
      code: 'PROCESS_LIST_FAILED',
    });
  });
});
