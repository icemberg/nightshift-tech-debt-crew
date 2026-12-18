import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { PermanentError } from '../../src/domain/errors.ts';
import { ProcessRunner } from '../../src/infrastructure/process/process-runner.ts';
import { installFakeBinaries, type FakeBinaries } from '../support/bin/fake-binaries.ts';
import { CANARY_PATTERN, CanarySecrets, canaryMarker } from '../support/canary-secrets.ts';
import { loadInjectionCorpus, renderPayload } from '../support/injections.ts';
import { writeScript } from '../support/process-scripts.ts';
import { TempFolders } from '../support/temp-folders.ts';

// Where gh, git and tirion keep their stored sign-ins.
const SIGN_IN_VARIABLES = {
  APPDATA: 'C:\\sign-in\\roaming',
  LOCALAPPDATA: 'C:\\sign-in\\local',
  USERPROFILE: 'C:\\sign-in\\profile',
  HOMEDRIVE: 'X:',
  HOMEPATH: '\\sign-in\\home',
  XDG_CONFIG_HOME: '/sign-in/config',
  XDG_DATA_HOME: '/sign-in/data',
};

describe('child processes', { timeout: 60_000 }, () => {
  const folders = new TempFolders();
  let fakes: FakeBinaries | undefined;

  afterEach(() => {
    vi.unstubAllEnvs();
    fakes?.cleanup();
    fakes = undefined;
    folders.removeAll();
  });

  it('get the stored sign-in folders but no canary variable of the parent', async () => {
    const secrets = CanarySecrets.create();
    const parent = {
      ...SIGN_IN_VARIABLES,
      ...secrets.env(),
      GH_TOKEN: canaryMarker('ghtoken'),
      UNKNOWN_VARIABLE: canaryMarker('unknown'),
    };
    for (const [name, value] of Object.entries(parent)) {
      vi.stubEnv(name, value);
    }
    const script = writeScript(folders.create('script'), 'show-env');

    const { stdout } = await new ProcessRunner({ env: process.env }).run({
      command: process.execPath,
      args: [script],
      cwd: folders.create('run'),
      timeoutMs: 30_000,
    });

    const childEnv = z.record(z.string(), z.string()).parse(JSON.parse(stdout));
    expect(childEnv).toMatchObject(SIGN_IN_VARIABLES);
    expect(stdout).not.toMatch(CANARY_PATTERN);
    expect(secrets.leaksIn(stdout)).toEqual([]);
  });

  it.each(loadInjectionCorpus().map((injection) => [injection.id, injection] as const))(
    'receive injected text %s unchanged as one argument, or it is refused',
    async (_id, injection) => {
      fakes = installFakeBinaries({ mvn: { rules: [{ args: [], exitCode: 0 }] } });
      const payload = renderPayload(injection);
      const run = new ProcessRunner({ env: process.env }).run({
        command: 'mvn',
        args: ['test', payload],
        cwd: folders.create('run'),
        timeoutMs: 30_000,
        env: fakes.extraEnv,
      });

      const [outcome] = await Promise.allSettled([run]);

      const received = fakes.calls().map((call) => call.args);
      if (outcome.status === 'fulfilled') {
        expect(received).toEqual([['test', payload]]);
      } else {
        expect(outcome.reason).toBeInstanceOf(PermanentError);
        expect(received).toEqual([]);
      }
    },
  );
});
