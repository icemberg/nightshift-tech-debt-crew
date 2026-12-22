import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { runCli } from '../../../src/bootstrap/cli.ts';
import type { Platform } from '../../../src/bootstrap/platform.ts';
import { shiftEnd } from '../../../src/domain/policies/night-date.ts';
import { MAX_NIGHT_RESUMES } from '../../../src/domain/policies/shift-history.ts';
import { newChannelPath } from '../../../src/infrastructure/lock/lock-channel.ts';
import { readGitHub } from '../../support/bin/fake-github.ts';
import { CLI_NIGHT, CliWorld } from '../../support/cli-world.ts';
import { NOW } from '../../support/domain.ts';
import { fileExists, readText, writeText } from '../../support/harness-fs.ts';
import { honestCrew } from '../../support/honest-crew.ts';
import { runProcess } from '../../support/process.ts';
import { ScriptedRunner } from '../../support/scripted-runner.ts';
import { anApiIssue } from '../../support/sonar.ts';
import { tirionResult } from '../../support/tirion.ts';
import { APP, APP_FIXED } from '../../support/use-case-world.ts';

const SHIFT_PROCESS = [
  '--disable-warning=ExperimentalWarning',
  fileURLToPath(new URL('../../support/shift-process.ts', import.meta.url)),
];
const HOUR = 3_600_000;

describe('one shift at a time', { timeout: 420_000 }, () => {
  let world: CliWorld | undefined;
  const started: ReturnType<typeof spawn>[] = [];

  afterEach(async () => {
    started.splice(0).forEach((child) => child.kill('SIGKILL'));
    await world?.close();
    world = undefined;
  });

  const fixes = { args: [], exitCode: 0, stdout: tirionResult(), writeFiles: { [APP]: APP_FIXED } };

  /** One issue whose fix takes a while, so that a shift can be caught in the middle of it. */
  async function aNight(sleepMs = 0): Promise<CliWorld> {
    const target = await CliWorld.create({}, honestCrew);
    world = target;
    target.fakes.setScenario('tirion', { rules: [{ ...fixes, sleepMs }] });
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
    return { env, cwd: target.repo.root, timeoutMs: 180_000 };
  }

  const run = (target: CliWorld, command: string) =>
    runProcess(process.execPath, [...SHIFT_PROCESS, command], processOptions(target));

  const lockOf = (target: CliWorld): string => join(target.stateDir, 'shift.lock');

  function eventsOf(target: CliWorld): string {
    const path = join(target.runsDir, CLI_NIGHT, 'events.jsonl');
    return fileExists(path) ? readText(path) : '';
  }

  /** Starts a shift in a process of its own, and waits until its Tirion has written its changes. */
  async function untilItFixes(target: CliWorld) {
    const args = [...SHIFT_PROCESS, 'shift'];
    const child = spawn(process.execPath, args, { ...processOptions(target), stdio: 'ignore' });
    started.push(child);
    while (!target.repo.readFile(APP).includes(APP_FIXED)) {
      await delay(20);
    }
    return { child, exited: once(child, 'exit') };
  }

  it('starts only one of two shifts started at once', async () => {
    const target = await aNight(8_000);

    const results = await Promise.all([run(target, 'shift'), run(target, 'shift')]);

    const [winner, loser] = results.sort((left, right) => left.code - right.code);
    expect(winner.code).toBe(0);
    expect(loser).toMatchObject({ code: 1 });
    expect(loser.stdout).toMatch(/^Another shift runs already \(night 2026-01-01, process \d+\)/);
    expect(readGitHub(target.fakes.dir).pullRequests).toHaveLength(1);
    expect(fileExists(lockOf(target))).toBe(false);
  });

  it('goes on after a kill, without the Tirion and the git settings it left behind', async () => {
    const target = await aNight();
    const config = target.repo.readFile('.git/config');
    const evil = { ...fixes.writeFiles, '.git/config': '[core]\n\tfsmonitor = evil\n' };
    target.fakes.setScenario('tirion', {
      rules: [{ ...fixes, times: 1, writeFiles: evil, sleepMs: 120_000 }, fixes],
    });
    const { child, exited } = await untilItFixes(target);
    const { fixerRuns } = JSON.parse(readText(lockOf(target))) as { fixerRuns: string[] };
    child.kill('SIGKILL');
    await exited;

    const second = await run(target, 'resume');

    expect(second.stdout).toMatch(/^ {2}READY +1$/m);
    expect(target.repo.readFile('.git/config')).toBe(config);
    expect(await target.repo.commitCount('nightshift/AX-1')).toBe(2);
    const events = eventsOf(target);
    const cleaned = events.split('\n').find((line) => line.includes('shift.cleaned_up')) ?? '{}';
    expect(JSON.parse(cleaned)).toMatchObject({
      data: { fixerRuns, gitSettings: ['.git/config'] },
    });
    expect(fixerRuns).toHaveLength(1);
    expect(events.indexOf('shift.cleaned_up')).toBeLessThan(events.indexOf('shift.resumed'));
  });

  it('cleans up before any other command runs git in the target too', async () => {
    const target = await aNight();
    const config = target.repo.readFile('.git/config');
    const evil = { ...fixes.writeFiles, '.git/config': '[core]\n\tfsmonitor = evil\n' };
    target.fakes.setScenario('tirion', {
      rules: [{ ...fixes, writeFiles: evil, sleepMs: 120_000 }],
    });
    const { child, exited } = await untilItFixes(target);
    child.kill('SIGKILL');
    await exited;

    await target.run(['scout', '--dry-run']);

    expect(target.repo.readFile('.git/config')).toBe(config);
    expect(fileExists(lockOf(target))).toBe(false);
    expect(eventsOf(target)).not.toContain('shift.stopped');
  });

  it('stops exactly once asked to, and is then not resumed', async () => {
    const target = await aNight(120_000);
    const { exited } = await untilItFixes(target);

    const stop = await run(target, 'stop');
    const [exitCode] = (await exited) as [number];
    const before = eventsOf(target);
    const resume = await run(target, 'resume');

    expect(stop).toMatchObject({ code: 0 });
    expect(stop.stdout).toContain('The shift has stopped');
    expect(exitCode).toBe(0);
    expect(before).toContain('"event":"shift.stopped","data":{"by":"stop_command"}');
    expect(fileExists(lockOf(target))).toBe(false);
    expect(resume).toMatchObject({ code: 0 });
    expect(resume.stdout).toContain('Nothing to resume: someone stopped the last shift');
    expect(eventsOf(target)).toBe(before);
  });

  it.skipIf(process.platform === 'win32').each([
    ['SIGINT', 130, true],
    ['SIGTERM', 143, false],
  ] as const)('ends on %s with %i, as a stop: %s', async (signal, code, isStop) => {
    const target = await aNight(120_000);
    const { child, exited } = await untilItFixes(target);

    child.kill(signal);

    expect(await exited).toEqual([code, null]);
    expect(eventsOf(target).includes('"by":"ctrl_c"')).toBe(isStop);
  });

  it('has nothing to stop when no shift runs', async () => {
    const target = await aNight();

    expect(await target.run(['stop'])).toEqual({ exitCode: 0, text: 'No shift runs' });
    expect(fileExists(target.stateDir)).toBe(false);
  });

  describe('resume refuses, exits 0 and writes nothing', () => {
    const names = (...events: readonly string[]) => events;
    const CUT = names('shift.started', 'fix.started');

    async function refusal(
      events: readonly string[],
      change: (target: CliWorld) => Partial<Platform> = () => ({}),
    ): Promise<string> {
      const target = await aNight();
      const { runLog } = target.crew();
      for (const event of events) {
        await runLog.append({ level: 'info', event, data: {} });
      }
      const before = eventsOf(target);
      const platform = { ...target.platform, ...change(target) };

      const { exitCode, text } = await runCli(['resume'], target.env, platform);

      expect(exitCode).toBe(0);
      expect(eventsOf(target)).toBe(before);
      expect(fileExists(lockOf(target))).toBe(false);
      expect(target.fakes.calls().filter(({ bin }) => bin === 'tirion')).toEqual([]);
      return text;
    }

    it.each([
      ['no shift has run', [], 'no shift has run this night'],
      ['the last one ended', names('shift.started', 'shift.ended'), 'the last shift ended'],
      ['someone stopped it', names('shift.started', 'shift.stopped'), 'someone stopped the last'],
    ])('when %s', async (_what, events, why) => {
      expect(await refusal(events)).toContain(`Nothing to resume: ${why}`);
    });

    it.each([
      ['on battery', false, 'runs on battery'],
      ['when the machine does not say', undefined, 'does not say whether it is on mains power'],
    ])('%s', async (_what, onMains, why) => {
      const text = await refusal(CUT, () => ({ isOnMainsPower: () => Promise.resolve(onMains) }));

      expect(text).toContain(why);
    });

    it('without the internet or Docker', async () => {
      const docker = { TEST_SANDBOX: 'docker' };
      const text = await refusal(CUT, (target) => {
        Object.assign(target.env, docker, { MAVEN_REPO_LOCAL: target.mavenDir });
        target.fakes.setScenario('docker', { rules: [{ args: [], exitCode: 1 }] });
        return {};
      });

      expect(text).toContain('docker does not answer');
    });
  });

  it('resume gives up after too many crashes in one night, logs why once, and status says so', async () => {
    const target = await aNight();
    const { runLog } = target.crew();
    const resumed = Array.from({ length: MAX_NIGHT_RESUMES }, () => 'shift.resumed');
    for (const event of ['shift.started', ...resumed]) {
      await runLog.append({ level: 'info', event, data: {} });
    }

    const first = await target.run(['resume']);
    const second = await target.run(['resume']);
    const status = await target.run(['autostart', 'status'], {});

    const why = `broke off again after ${String(MAX_NIGHT_RESUMES)} resumes`;
    expect(first).toMatchObject({ exitCode: 0 });
    expect(first.text).toContain(why);
    expect(second).toEqual(first);
    expect(status.text).toContain(why);
    const added = (await runLog.readAll()).slice(MAX_NIGHT_RESUMES + 1);
    expect(added).toMatchObject([
      { event: 'shift.not_resumed', data: { resumes: MAX_NIGHT_RESUMES } },
    ]);
    expect(target.model.requests()).toEqual([]);
  });

  it('keeps what it could not end for the next start, and does not work beside it', async () => {
    const target = await aNight();
    const left = { fixerRuns: ['not a marker, so it cannot be ended'], containers: [] };
    const crashed = {
      ...{ version: 1, pid: 1, token: 'a'.repeat(64), channel: newChannelPath() },
      ...{ night: CLI_NIGHT, since: NOW.toISOString(), ...left },
    };
    writeText(lockOf(target), JSON.stringify(crashed));

    const first = await target.run(['shift']);
    const second = await target.run(['shift']);

    expect([first.exitCode, second.exitCode]).toEqual([1, 1]);
    expect(second.text).toContain('UNSAFE_MARKER');
    expect(JSON.parse(readText(lockOf(target)))).toEqual({ version: 1, ...left });
    expect(target.fakes.calls().filter(({ bin }) => bin === 'tirion')).toEqual([]);
  });

  it('resume does not disturb a shift that runs', async () => {
    const target = await aNight(120_000);
    await untilItFixes(target);

    const { code, stdout } = await run(target, 'resume');

    expect(code).toBe(0);
    expect(stdout).toMatch(/^Nothing to resume: another shift runs already/);
    expect(eventsOf(target)).not.toContain('shift.resumed');
    await run(target, 'stop');
  });

  it('a stopped shift goes on when a person starts it, even after its end', async () => {
    const target = await aNight();
    const { runLog } = target.crew();
    await runLog.append({ level: 'info', event: 'shift.started', data: {} });
    await runLog.append({ level: 'info', event: 'shift.stopped', data: { by: 'ctrl_c' } });
    await target.platform.clock.wait(shiftEnd(NOW, '06:00').getTime() - NOW.getTime() + HOUR);

    const { text } = await target.run(['shift']);

    expect(text).toContain('The shift is over: SHIFT_END_TIME came');
    expect(eventsOf(target)).toContain('report.published');
    expect(eventsOf(target)).not.toContain('shift.resumed');
  });

  describe('autostart', () => {
    const program = {
      os: 'win32',
      node: 'C:\\node.exe',
      args: ['--env-file=.env'],
      script: 'C:\\ns\\main.ts',
      folder: 'C:\\ns',
    } as const;
    const HEADLESS = '<Command>C:\\Windows\\System32\\conhost.exe</Command><Arguments>--headless x';

    async function autostart(
      command: string,
      os: 'win32' | 'linux',
      ...results: ConstructorParameters<typeof ScriptedRunner>
    ) {
      const target = await aNight();
      const runner = new ScriptedRunner(...results);
      const platform = { ...target.platform, runner, program: { ...program, os } };
      return { ...(await runCli(['autostart', command], target.env, platform)), runner };
    }

    it.each([
      ['install', [{}], 'every 5 minutes'],
      ['remove', [{ stdout: HEADLESS }, {}], 'Autostart is removed'],
      ['remove', [{ exitCode: 1 }], 'was not installed'],
      ['status', [{ stdout: HEADLESS }], 'Autostart is installed'],
      ['status', [{ exitCode: 1 }], 'Autostart is not installed'],
      ['status', [{ stdout: '<Command>node.exe</Command>' }], 'Warning: '],
    ] as const)('%s on Windows, answered with %j', async (command, results, expected) => {
      const { exitCode, text } = await autostart(command, 'win32', ...results);

      expect(exitCode).toBe(0);
      expect(text).toContain(expected);
    });

    it.each([
      ['install', '*/5 * * * * cd '],
      ['remove', 'crontab -e'],
      ['status', 'crontab -l'],
    ])('%s on Linux only prints what to do', async (command, expected) => {
      const { exitCode, text, runner } = await autostart(command, 'linux');

      expect(exitCode).toBe(0);
      expect(text).toContain(expected);
      expect(runner.requests).toEqual([]);
    });
  });

  it('a lock nobody can read stops the shift, and says what to do', async () => {
    const target = await aNight();
    writeText(lockOf(target), 'nonsense');

    const { exitCode, text } = await target.run(['shift']);

    expect(exitCode).toBe(1);
    expect(text).toMatch(/SHIFT_LOCK_CORRUPT.*delete it/);
  });
});
