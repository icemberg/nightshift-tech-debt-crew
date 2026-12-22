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

  async function aNight(): Promise<CliWorld> {
    const target = await CliWorld.create({}, honestCrew);
    world = target;
    target.fakes.setScenario('tirion', {
      rules: [{ args: [], exitCode: 0, stdout: tirionResult(), writeFiles: { [APP]: APP_FIXED } }],
    });
    target.sonar.setIssues([anApiIssue({ key: 'AX-1' })]);
    target.passEveryGate();
    return target;
  }

  function processOptions(target: CliWorld) {
    const env = {
      ...target.repo.env,
      ...target.fakes.extraEnv,
      ...target.env,
      NS_TEST_SONAR_URL: target.sonar.url,
      NS_TEST_MODEL_URL: target.model.url,
    };
    return { env, cwd: target.repo.root };
  }

  /** Runs a shift in a process of its own and kills it once its log holds this event. */
  async function killAt(target: CliWorld, event: string): Promise<string> {
    const first = spawn(process.execPath, SHIFT, { ...processOptions(target), stdio: 'ignore' });
    const exited = once(first, 'exit');
    while (!eventsOf(target).includes(event)) {
      await delay(20);
    }
    first.kill('SIGKILL');
    await exited;
    return eventsOf(target);
  }

  it('while it waits for an outage goes on when it is started again', async () => {
    const target = await aNight();
    target.sonar.failNext(503, 10_000);

    const cutShort = await killAt(target, 'shift.waiting');
    target.sonar.recover();
    const options = { ...processOptions(target), timeoutMs: 180_000 };
    const second = await runProcess(process.execPath, SHIFT, options);

    expect(cutShort).toContain('"down":["sonarqube"]');
    expect(cutShort).not.toContain('shift.continued');
    expect(second.stdout).toMatch(/^ {2}READY +1$/m);
    expect(readGitHub(target.fakes.dir).pullRequests).toHaveLength(1);
    expect(eventsOf(target).match(/"event":"fix\.started"/g)).toHaveLength(1);
  });

  it('inside fix_issue resumes with one commit and one pull request', async () => {
    const target = await aNight();
    const { env, cwd } = processOptions(target);

    const cutShort = await killAt(target, 'fix.started');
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
