import { readdir, readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

import { z } from 'zod';

import { PermanentError } from '../../domain/errors.ts';
import { parseJson } from '../json/parse-json.ts';
import { outputExcerpt } from './output-excerpt.ts';
import type { CommandRunner } from './process-runner.ts';
import { isRunning, killProcessTree, killWithGroup } from './process-tree.ts';
import { runPowerShell, windowsTool } from './windows-tools.ts';

/** The name of a temp folder of one run: nothing else on this machine has it on its command line. */
const MARKER = /^nightshift-[A-Za-z0-9]{6}$/;

/** How long a killed process gets to be gone, and how often one is asked for by its pid alone. */
const GONE_WITHIN_MS = 10_000;
const LOOK_EVERY_MS = 50;

const LIST_SCRIPT =
  'Get-CimInstance Win32_Process -Property ProcessId,CommandLine -ErrorAction Stop | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress';

const processListSchema = z.array(
  z.object({ ProcessId: z.int(), CommandLine: z.string().nullable() }),
);

export interface RunningProcess {
  readonly pid: number;
  readonly commandLine: string;
}

export type ListProcesses = () => Promise<readonly RunningProcess[]>;

/**
 * Ends every process with this marker in a path on its command line, and everything it started: a run that
 * went on after the crew crashed. A pid is not enough, since the system may have given it to another program.
 * True when there was one. A process of another user is none of ours: the crew never starts one.
 *
 * It lists the processes at most twice, since on a busy machine that takes many seconds: to find them, and to
 * confirm that none is left, also none that started in between.
 *
 * @throws PermanentError PROCESS_LIST_FAILED when the processes cannot be listed, and LEFTOVER_STILL_RUNS when
 *   one does not end: it could still change the target, so no shift may start.
 */
export async function endLeftoverRun(
  runner: CommandRunner,
  marker: string,
  list: ListProcesses = () => listProcesses(runner),
): Promise<boolean> {
  if (!MARKER.test(marker)) {
    const message = `Not the marker of a run: ${JSON.stringify(marker)}`;
    throw new PermanentError('UNSAFE_MARKER', message);
  }
  const found = markedPids(await list(), marker);
  const foreign = new Set<number>();
  await Promise.all(
    found.map(async (pid) => {
      if (!(await killOurs(pid))) {
        foreign.add(pid);
      }
    }),
  );
  const killed = found.filter((pid) => !foreign.has(pid));
  if (killed.length === 0) {
    return false;
  }
  await waitUntilGone(killed);
  if (markedPids(await list(), marker).some((pid) => !foreign.has(pid))) {
    const message = `A run of a shift that crashed (${marker}) does not end; end it yourself`;
    throw new PermanentError('LEFTOVER_STILL_RUNS', message, { context: { marker } });
  }
  return true;
}

function markedPids(processes: readonly RunningProcess[], marker: string): readonly number[] {
  const folders = [`${marker}/`, `${marker}\\`];
  return processes
    .filter(({ commandLine }) => folders.some((folder) => commandLine.includes(folder)))
    .map(({ pid }) => pid);
}

/** Returns when the time is up too: the system may have given a pid to another program, so only a listing can tell. */
async function waitUntilGone(pids: readonly number[]): Promise<void> {
  const deadline = performance.now() + GONE_WITHIN_MS;
  while (pids.some(isRunning) && performance.now() < deadline) {
    await delay(LOOK_EVERY_MS);
  }
}

/** False when the process belongs to another user. On Windows one that cannot be ended stays in the list. */
async function killOurs(pid: number): Promise<boolean> {
  if (process.platform !== 'win32') {
    return killWithGroup(pid);
  }
  await killProcessTree(pid, windowsTool('taskkill.exe'));
  return true;
}

function listProcesses(runner: CommandRunner): Promise<readonly RunningProcess[]> {
  return process.platform === 'win32' ? windowsProcesses(runner) : linuxProcesses();
}

async function windowsProcesses(runner: CommandRunner): Promise<readonly RunningProcess[]> {
  const { exitCode, stdout, stderr } = await runPowerShell(runner, LIST_SCRIPT);
  const parsed = parseJson(stdout, processListSchema);
  if (exitCode !== 0 || !parsed.ok) {
    const message = `Windows did not list its processes: ${outputExcerpt(stderr)}`;
    throw new PermanentError('PROCESS_LIST_FAILED', message);
  }
  return parsed.value.map(({ ProcessId, CommandLine }) => ({
    pid: ProcessId,
    commandLine: CommandLine ?? '',
  }));
}

async function linuxProcesses(): Promise<readonly RunningProcess[]> {
  const pids = (await readdir('/proc')).filter((name) => /^\d+$/.test(name));
  return Promise.all(
    pids.map(async (pid) => {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- a number the system itself gave
      const text = await readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '');
      return { pid: Number(pid), commandLine: text.replaceAll('\0', ' ') };
    }),
  );
}
