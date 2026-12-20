import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { readGitHub } from '../../support/bin/fake-github.ts';
import { CLI_NIGHT, CliWorld } from '../../support/cli-world.ts';
import { fileExists, readText } from '../../support/harness-fs.ts';
import { honestCrew } from '../../support/honest-crew.ts';
import { runProcess } from '../../support/process.ts';
import { anApiIssue } from '../../support/sonar.ts';
import { tirionResult } from '../../support/tirion.ts';
import { APP, APP_FIXED } from '../../support/use-case-world.ts';

const SHIFT = [
  '--disable-warning=ExperimentalWarning',
  fileURLToPath(new URL('../../support/shift-process.ts', import.meta.url)),
  'shift',
];

describe('a shift that is killed', { timeout: 240_000 }, () => {
  let world: CliWorld | undefined;

  afterEach(async () => {
    await world?.close();
    world = undefined;
  });

  function eventsOf(target: CliWorld): string {
    const path = join(target.runsDir, CLI_NIGHT, 'events.jsonl');
    return fileExists(path) ? readText(path) : '';
  }

  it('inside fix_issue resumes with one commit and one pull request', async () => {
    const target = await CliWorld.create({}, honestCrew);
    world = target;
    target.fakes.setScenario('tirion', {
      rules: [{ args: [], exitCode: 0, stdout: tirionResult(), writeFiles: { [APP]: APP_FIXED } }],
    });
    target.sonar.setIssues([anApiIssue({ key: 'AX-1' })]);
    target.passEveryGate();
    const env = {
      ...target.repo.env,
      ...target.fakes.extraEnv,
      ...target.env,
      NS_TEST_SONAR_URL: target.sonar.url,
      NS_TEST_MODEL_URL: target.model.url,
    };
    const cwd = target.repo.root;

    const first = spawn(process.execPath, SHIFT, { env, cwd, stdio: 'ignore' });
    const exited = once(first, 'exit');
    while (!eventsOf(target).includes('fix.started')) {
      await delay(20);
    }
    first.kill('SIGKILL');
    await exited;
    const cutShort = eventsOf(target);
    const second = await runProcess(process.execPath, SHIFT, { env, cwd, timeoutMs: 180_000 });

    expect(cutShort).not.toContain('fix.completed');
    expect(second.stdout).toMatch(/^ {2}READY +1$/m);
    expect(second.stdout).toMatch(/^Recovered crashes +1$/m);
    expect(second.code).toBe(0);
    expect(await target.repo.commitCount('nightshift/AX-1')).toBe(2);
    expect(readGitHub(target.fakes.dir).pullRequests).toHaveLength(1);
    expect(eventsOf(target).match(/"event":"fix\.started"/g)).toHaveLength(1);
    expect(eventsOf(target)).toContain('shift.resumed');
  });
});
