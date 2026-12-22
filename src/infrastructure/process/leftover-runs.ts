import { readdir, readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

import { z } from 'zod';

import { PermanentError } from '../../domain/errors.ts';
import { parseJson } from '../json/parse-json.ts';
import { outputExcerpt } from './output-excerpt.ts';
import type { CommandRunner } from './process-runner.ts';
import { killProcessTree, killWithGroup } from './process-tree.ts';
import { runPowerShell, windowsTool } from './windows-tools.ts';

/** The name of a temp folder of one run: nothing else on this machine has it on its command line. */
const MARKER = /^nightshift-[A-Za-z0-9]{6}$/;

const MAX_LOOKS = 10;
const LOOK_AGAIN_MS = 300;

const LIST_SCRIPT =
  'Get-CimInstance Win32_Process -Property ProcessId,CommandLine -ErrorAction Stop | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress';

const processListSchema = z.array(
  z.object({ ProcessId: z.int(), CommandLine: z.string().nullable() }),
);

interface RunningProcess {
  readonly pid: number;
  readonly commandLine: string;
}

/**
 * Ends every process with this marker in a path on its command line, and everything it started: a run that
 * went on after the crew crashed. A pid is not enough, since the system may have given it to another program.
 * True when there was one. A process of another user is none of ours: the crew never starts one.
 *
 * @throws PermanentError PROCESS_LIST_FAILED when the processes cannot be listed, and LEFTOVER_STILL_RUNS when
 *   one does not end: it could still change the target, so no shift may start.
 */
export async function endLeftoverRun(runner: CommandRunner, marker: string): Promise<boolean> {
  if (!MARKER.test(marker)) {
    const message = `Not the marker of a run: ${JSON.stringify(marker)}`;
    throw new PermanentError('UNSAFE_MARKER', message);
  }
  const foreign = new Set<number>();
  let wasThere = false;
  for (let look = 1; look <= MAX_LOOKS; look += 1) {
    const found = (await listProcesses(runner)).filter(
      ({ pid, commandLine }) =>
        !foreign.has(pid) &&
        [`${marker}/`, `${marker}\\`].some((folder) => commandLine.includes(folder)),
    );
    if (found.length === 0) {
      return wasThere;
    }
    for (const { pid } of found) {
      if (await killOurs(pid)) {
        wasThere = true;
      } else {
        foreign.add(pid);
      }
    }
    await delay(LOOK_AGAIN_MS);
  }
  const message = `A run of a shift that crashed (${marker}) does not end; end it yourself`;
  throw new PermanentError('LEFTOVER_STILL_RUNS', message, { context: { marker } });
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
