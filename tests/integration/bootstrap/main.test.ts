import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import {
  installFakeBinaries,
  pathStartingWith,
  writeLauncher,
  type FakeBinaries,
} from '../../support/bin/fake-binaries.ts';
import { CanarySecrets } from '../../support/canary-secrets.ts';
import { validConfigEnv } from '../../support/config-env.ts';
import { writeText } from '../../support/harness-fs.ts';
import { ConnectionWatcher, writeScript } from '../../support/process-scripts.ts';
import { runProcess } from '../../support/process.ts';
import { TempFolders } from '../../support/temp-folders.ts';

const MAIN = fileURLToPath(new URL('../../../src/bootstrap/main.ts', import.meta.url));
const ON_WINDOWS = process.platform === 'win32';

describe('main.ts', { timeout: 60_000 }, () => {
  const folders = new TempFolders();
  let fakes: FakeBinaries | undefined;

  afterEach(() => {
    fakes?.cleanup();
    fakes = undefined;
    folders.removeAll();
  });

  it('runs doctor, shows no secret and exits 1 on a failed check', async () => {
    const secrets = CanarySecrets.create();
    fakes = installFakeBinaries();
    const env = { ...fakes.env, ...secrets.env(), MAX_SEVERITY: 'BLOCKER' };
    const cwd = folders.create('run');

    const { code, stdout, stderr } = await runProcess(process.execPath, [MAIN, 'doctor'], {
      cwd,
      env,
      timeoutMs: 50_000,
    });

    expect(code).toBe(1);
    expect(stdout).toMatch(/^FAIL +MAX_SEVERITY +must be one of/m);
    expect(secrets.leaksIn(stdout + stderr)).toEqual([]);
  });

  it('reads its settings from a file given with --env-file', async () => {
    const folder = folders.create('env');
    fakes = installFakeBinaries();
    const settings = {
      ...validConfigEnv({ TARGET_REPO_PATH: join(folder, 'target') }),
      RUNS_DIR: join(folder, 'runs'),
      STATE_DIR: join(folder, 'state'),
    };
    const file = join(folder, '.env');
    const lines = Object.entries(settings).map(([name, value]) => `${name}=${value}`);
    writeText(file, `${lines.join('\n')}\n`);

    const args = [`--env-file=${file}`, MAIN, 'report', '2026-01-01'];
    const { code, stdout } = await runProcess(process.execPath, args, {
      cwd: folder,
      env: fakes.env,
      timeoutMs: 50_000,
    });

    expect(stdout.trim()).toBe('Night 2026-01-01: nothing was recorded');
    expect(code).toBe(1);
  });

  it('takes a key from its real environment, which an empty line in the file does not blank', async () => {
    const folder = folders.create('env');
    fakes = installFakeBinaries();
    const secrets = CanarySecrets.create();
    const { SONAR_TOKEN, OPENAI_API_KEY = '' } = secrets.env();
    const settings = validConfigEnv({
      TARGET_REPO_PATH: join(folder, 'target'),
      OPENAI_API_KEY: '',
      SONAR_TOKEN,
      // Wrong in the file and right in the environment, so it also shows which of the two wins.
      MAX_SEVERITY: 'BLOCKER',
      MAX_EFFORT_MINUTES: 'none',
    });
    const file = join(folder, '.env');
    const lines = Object.entries(settings).map(([name, value]) => `${name}=${value ?? ''}`);
    writeText(file, `${lines.join('\n')}\n`);

    const { stdout, stderr } = await runProcess(
      process.execPath,
      [`--env-file=${file}`, MAIN, 'doctor'],
      {
        cwd: folder,
        env: { ...fakes.env, OPENAI_API_KEY, MAX_SEVERITY: 'MAJOR' },
        timeoutMs: 50_000,
      },
    );

    expect(stdout).toMatch(/^OK +OPENAI_API_KEY +present$/m);
    expect(stdout).toMatch(/^FAIL +MAX_EFFORT_MINUTES /m);
    expect(stdout).not.toContain('MAX_SEVERITY');
    expect(secrets.leaksIn(stdout + stderr)).toEqual([]);
  });

  it.skipIf(ON_WINDOWS).each([
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ] as const)('ends a running tool on %s and exits %i', async (signal, exitCode) => {
    const watcher = await ConnectionWatcher.start();
    const binDir = folders.create('bin');
    const script = writeScript(binDir, 'signals');
    writeLauncher(binDir, 'tirion', [process.execPath, script, watcher.port, 'obey']);
    const env = { ...process.env, PATH: pathStartingWith(binDir) };
    const child = spawn(process.execPath, [MAIN, 'doctor'], { env, stdio: 'ignore' });
    const exited = once(child, 'exit');
    await watcher.firstConnected;

    child.kill(signal);

    expect(await exited).toEqual([exitCode, null]);
    await watcher.firstConnectionClosed;
    await watcher.close();
  });
});
