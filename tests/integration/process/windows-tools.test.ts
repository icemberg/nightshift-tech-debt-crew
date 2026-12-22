import { describe, expect, it } from 'vitest';

import { ProcessRunner } from '../../../src/infrastructure/process/process-runner.ts';
import { runPowerShell, windowsTool } from '../../../src/infrastructure/process/windows-tools.ts';

describe.runIf(process.platform === 'win32')('runPowerShell', { timeout: 60_000 }, () => {
  // Else it searches every module of the machine for each command, which takes 20 s on a runner of GitHub.
  it('looks for commands only in the modules of Windows itself', async () => {
    const runner = new ProcessRunner({ env: process.env });

    const { stdout } = await runPowerShell(
      runner,
      '$env:PSModulePath; (Get-Command ConvertTo-Json).Name; (Get-Command Get-CimInstance).Name',
    );

    const modules = windowsTool('WindowsPowerShell', 'v1.0', 'Modules');
    const lines = stdout.trim().split(/\r?\n/);
    expect(lines[0]?.toLowerCase()).toBe(modules.toLowerCase());
    expect(lines.slice(1)).toEqual(['ConvertTo-Json', 'Get-CimInstance']);
  });
});
