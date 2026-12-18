import { execFile } from 'node:child_process';

import { systemErrorCode } from '../system-error.ts';

const TASKKILL_TIMEOUT_MS = 10_000;

/**
 * Kills a process and everything it started. On Linux the process must lead its own group (spawned
 * `detached`). Best effort: the caller decides by waiting for the process to exit.
 */
export async function killProcessTree(pid: number, taskkill: string): Promise<void> {
  if (process.platform === 'win32') {
    await runTaskkill(taskkill, pid);
  } else {
    killGroup(pid);
  }
}

function runTaskkill(taskkill: string, pid: number): Promise<void> {
  return new Promise((resolve) => {
    const args = ['/PID', String(pid), '/T', '/F'];
    const options = { timeout: TASKKILL_TIMEOUT_MS, windowsHide: true };
    // taskkill also fails when the process ended by itself, so its exit code proves nothing.
    execFile(taskkill, args, options, () => {
      resolve();
    });
  });
}

function killGroup(pid: number): void {
  try {
    process.kill(-pid, 'SIGKILL');
  } catch (error) {
    if (systemErrorCode(error) !== 'ESRCH') {
      throw error;
    }
    // ESRCH: the whole group is already gone, which is what we want.
  }
}
