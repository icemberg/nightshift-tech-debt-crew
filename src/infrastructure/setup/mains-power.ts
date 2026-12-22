import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { CommandRunner } from '../process/process-runner.ts';
import { runPowerShell } from '../process/windows-tools.ts';

const POWER_SCRIPT =
  'Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SystemInformation]::PowerStatus.PowerLineStatus.ToString()';

/** Whether the machine has mains power; undefined when it does not say. */
export async function isOnMainsPower(
  runner: CommandRunner,
  os: NodeJS.Platform = process.platform,
  suppliesFolder = '/sys/class/power_supply',
): Promise<boolean | undefined> {
  if (os !== 'win32') {
    return linuxPower(suppliesFolder);
  }
  const { exitCode, stdout } = await runPowerShell(runner, POWER_SCRIPT);
  const status = exitCode === 0 ? stdout.trim() : '';
  return status === 'Online' ? true : status === 'Offline' ? false : undefined;
}

async function linuxPower(folder: string): Promise<boolean | undefined> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- a fixed folder of the system
  const names = await readdir(folder).catch(() => []);
  const supplies = await Promise.all(
    names.map(async (name) => ({
      isBattery: (await textOf(join(folder, name, 'type'))) === 'Battery',
      isOnline: (await textOf(join(folder, name, 'online'))) === '1',
    })),
  );
  const chargers = supplies.filter(({ isBattery }) => !isBattery);
  if (chargers.length === supplies.length || chargers.some(({ isOnline }) => isOnline)) {
    return true;
  }
  return chargers.length === 0 ? undefined : false;
}

async function textOf(path: string): Promise<string> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- a fixed name in a folder of the system
  return (await readFile(path, 'utf8').catch(() => '')).trim();
}
