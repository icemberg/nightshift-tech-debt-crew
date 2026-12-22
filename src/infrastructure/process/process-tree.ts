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
    signalProcessGroup(pid, 'SIGKILL');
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

/** Sends a signal to a process, or to a whole group when the pid is negative. */
type Kill = (pid: number, signal: NodeJS.Signals) => unknown;

/**
 * Kills a process that may or may not lead a group, and the group if it does. Not for Windows. False when it
 * belongs to another user, so this one may not touch it.
 */
export function killWithGroup(
  pid: number,
  kill: Kill = (target, signal) => process.kill(target, signal),
): boolean {
  let isOurs = true;
  for (const target of [-pid, pid]) {
    try {
      kill(target, 'SIGKILL');
      isOurs = true;
    } catch (error) {
      const code = systemErrorCode(error);
      if (code !== 'ESRCH' && code !== 'EPERM') {
        throw error;
      }
      // The last answer counts: it is about the process itself.
      isOurs = code !== 'EPERM';
    }
  }
  return isOurs;
}

/** Asks the system about one pid, which is cheap. True also for a process of another user. */
export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return systemErrorCode(error) !== 'ESRCH';
  }
}

/** Sends a signal to a process and everything in its group. Not for Windows, which has no groups. */
export function signalProcessGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch (error) {
    if (systemErrorCode(error) !== 'ESRCH') {
      throw error;
    }
    // ESRCH: the whole group is already gone, so there is nothing left to stop.
  }
}
