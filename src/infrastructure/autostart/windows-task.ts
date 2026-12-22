import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { PermanentError } from '../../domain/errors.ts';
import { outputExcerpt } from '../process/output-excerpt.ts';
import type { CommandRunner, ProcessResult } from '../process/process-runner.ts';
import { withTempFolder } from '../process/temp-file.ts';
import { windowsTool } from '../process/windows-tools.ts';
import { refuseUnsafe, resumeArguments, type Program } from './program.ts';

/** SHOWS_A_WINDOW: the task is there, but would open a console window every 5 minutes. */
export type TaskStatus = 'HEADLESS' | 'SHOWS_A_WINDOW' | 'NOT_INSTALLED';

const TIMEOUT_MS = 60_000;

// A quote or a last backslash would end an argument in another place; Windows replaces %NAME% and $(Arg0).
const UNSAFE = /["%\p{Cc}]|\$\(|(?:\\$)/u;

/**
 * A task of the Windows Task Scheduler that runs `resume` every 5 minutes, for the signed-in user: no stored
 * password and no administrator rights. `conhost.exe --headless` gives node a console without a window.
 */
export class WindowsTask {
  readonly #runner: CommandRunner;
  readonly #program: Program;

  public constructor(runner: CommandRunner, program: Program) {
    this.#runner = runner;
    this.#program = program;
  }

  /** Of its own for each folder and settings file, so two installations do not replace each other. */
  public get name(): string {
    const { args, script, folder } = this.#program;
    const id = createHash('sha256')
      .update(JSON.stringify([args, script, folder]))
      .digest('hex');
    return `NightShift resume ${id.slice(0, 8)}`;
  }

  /** Adds the task, or replaces it. */
  public async install(): Promise<void> {
    const xml = taskXml(this.#program, windowsTool('conhost.exe'));
    await withTempFolder(async (folder) => {
      const path = join(folder, 'task.xml');
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- a fixed name in our own new temp folder
      await writeFile(path, `\uFEFF${xml}`, 'utf16le');
      await this.#change(['/Create', '/TN', this.name, '/XML', path, '/F']);
    });
  }

  /** False when there was no task to remove. */
  public async remove(): Promise<boolean> {
    if ((await this.status()) === 'NOT_INSTALLED') {
      return false;
    }
    await this.#change(['/Delete', '/TN', this.name, '/F']);
    return true;
  }

  public async status(): Promise<TaskStatus> {
    const { exitCode, stdout } = await this.#schtasks(['/Query', '/TN', this.name, '/XML']);
    if (exitCode !== 0) {
      return 'NOT_INSTALLED';
    }
    const isHeadless =
      /<Command>[^<]*\\conhost\.exe<\/Command>/i.test(stdout) &&
      stdout.includes('<Arguments>--headless ');
    return isHeadless ? 'HEADLESS' : 'SHOWS_A_WINDOW';
  }

  async #change(args: readonly string[]): Promise<void> {
    const { exitCode, stdout, stderr } = await this.#schtasks(args);
    if (exitCode !== 0) {
      const said = outputExcerpt(stderr === '' ? stdout : stderr);
      const message = `Windows refused to change the scheduled task ${this.name}: ${said}`;
      throw new PermanentError('AUTOSTART_FAILED', message);
    }
  }

  #schtasks(args: readonly string[]): Promise<ProcessResult> {
    const command = windowsTool('schtasks.exe');
    return this.#runner.run({ command, args, cwd: windowsTool(), timeoutMs: TIMEOUT_MS });
  }
}

/** Everything but the program it runs. */
const TASK_HEAD = `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>NightShift: goes on with a shift that a crash or a restart cut short</Description>
  </RegistrationInfo>
  <Triggers>
    <TimeTrigger>
      <Repetition>
        <Interval>PT5M</Interval>
        <StopAtDurationEnd>false</StopAtDurationEnd>
      </Repetition>
      <StartBoundary>2026-01-01T00:00:00</StartBoundary>
      <Enabled>true</Enabled>
    </TimeTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Enabled>true</Enabled>
  </Settings>
`;

/** @throws PermanentError AUTOSTART_UNSAFE_PATH for a path Windows would read as something else. */
export function taskXml(program: Program, conhost: string): string {
  refuseUnsafe(program, UNSAFE);
  const command = [program.node, ...resumeArguments(program)].map((text) => `"${text}"`);
  const action = ['--headless', ...command].join(' ');
  return `${TASK_HEAD}  <Actions Context="Author">
    <Exec>
      <Command>${escaped(conhost)}</Command>
      <Arguments>${escaped(action)}</Arguments>
      <WorkingDirectory>${escaped(program.folder)}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
`;
}

function escaped(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}
