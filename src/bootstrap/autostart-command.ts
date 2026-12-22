import { loadConfig } from '../config/schema.ts';
import { cronLine } from '../infrastructure/autostart/cron-line.ts';
import type { TaskStatus, WindowsTask } from '../infrastructure/autostart/windows-task.ts';
import { environmentValue, type Environment } from '../infrastructure/process/child-environment.ts';
import { createWindowsTask } from './container.ts';
import type { CommandOutput } from './output.ts';
import type { Platform } from './platform.ts';
import { resumeGaveUp } from './resume-command.ts';

export const AUTOSTART_ACTIONS = ['install', 'remove', 'status'] as const;

export type AutostartAction = (typeof AUTOSTART_ACTIONS)[number];

const STATUS: Readonly<Record<TaskStatus, string>> = {
  HEADLESS: 'Autostart is installed: every 5 minutes, without a window, while you are signed in',
  SHOWS_A_WINDOW:
    'Warning: the task does not start with conhost.exe --headless, so it may open a window every 5 minutes. Install it again',
  NOT_INSTALLED: 'Autostart is not installed',
};

/** Lets the system run `resume` every 5 minutes, with the same settings file as this command. */
export async function autostartCommand(
  env: Environment,
  platform: Platform,
  action: AutostartAction,
): Promise<CommandOutput> {
  // With settings that are not valid, the task would only fail where nobody sees it.
  const config = loadConfig(env);
  const lines =
    platform.program.os === 'win32'
      ? await onWindows(createWindowsTask(platform), action)
      : onLinux(env, platform, action);
  const gaveUp = action === 'status' ? await resumeGaveUp(config, platform) : undefined;
  return { lines: gaveUp === undefined ? lines : [...lines, `Warning: ${gaveUp}`], exitCode: 0 };
}

async function onWindows(task: WindowsTask, action: AutostartAction): Promise<readonly string[]> {
  if (action === 'install') {
    await task.install();
    return [
      `Autostart is installed as "${task.name}": every 5 minutes, without a window, while you are signed in`,
      'It goes on only with a shift that a crash or a restart cut short, never with one you stopped',
      'It reads the same settings file. A key that you set only in this terminal is missing there',
    ];
  }
  if (action === 'remove') {
    return [(await task.remove()) ? 'Autostart is removed' : 'Autostart was not installed'];
  }
  return [STATUS[await task.status()]];
}

/** Prints what to do: a crontab belongs to its user. */
function onLinux(
  env: Environment,
  { program }: Platform,
  action: AutostartAction,
): readonly string[] {
  if (action === 'install') {
    const line = cronLine(program, environmentValue(env, 'PATH') ?? '');
    return ['Add this line with: crontab -e', line];
  }
  return action === 'remove'
    ? ['Remove the line that ends in resume with: crontab -e']
    : ['Look for a line that ends in resume with: crontab -l'];
}
