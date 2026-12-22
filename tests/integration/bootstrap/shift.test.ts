import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { readGitHub } from '../../support/bin/fake-github.ts';
import { CLI_NIGHT, CliWorld } from '../../support/cli-world.ts';
import type { Env } from '../../support/config-env.ts';
import { NOW } from '../../support/domain.ts';
import { fileExists, readText } from '../../support/harness-fs.ts';
import { honestCrew } from '../../support/honest-crew.ts';
import { anApiIssue } from '../../support/sonar.ts';
import { tirionResult } from '../../support/tirion.ts';
import { APP, APP_FIXED } from '../../support/use-case-world.ts';

const KEY = 'a-model-key-that-must-not-show';

// The longest night takes 40 s alone, and several times that next to every other suite.
describe('the shift command', { timeout: 420_000 }, () => {
  let world: CliWorld | undefined;

  afterEach(async () => {
    await world?.close();
    world = undefined;
  });

  /** Two issues, a Tirion that fixes each, and a gate that passes. Only the models are scripted. */
  async function aNight(settings: Env = {}): Promise<CliWorld> {
    world = await CliWorld.create({ OPENAI_API_KEY: KEY, ...settings }, honestCrew);
    const writeFiles = { [APP]: APP_FIXED };
    world.fakes.setScenario('tirion', {
      rules: [{ args: [], exitCode: 0, stdout: tirionResult(), writeFiles }],
    });
    world.sonar.setIssues([anApiIssue({ key: 'AX-1' }), anApiIssue({ key: 'AX-2' })]);
    world.passEveryGate();
    return world;
  }

  it('runs a whole night: every issue gets a verified pull request, and the report says so', async () => {
    const target = await aNight();

    const { exitCode, text } = await target.run(['shift']);

    expect(text).toContain('The shift is over: SHIFT_END_TIME came');
    expect(text).toMatch(/^ {2}READY +2$/m);
    expect(exitCode).toBe(0);
    expect(readGitHub(target.fakes.dir).pullRequests).toMatchObject([
      { branch: 'nightshift/AX-1', state: 'OPEN' },
      { branch: 'nightshift/AX-2', state: 'OPEN' },
    ]);
    expect(await target.repo.originBranches()).toEqual([
      'main',
      'nightshift/AX-1',
      'nightshift/AX-2',
    ]);
    const folder = join(target.runsDir, CLI_NIGHT);
    const report = readText(join(folder, 'morning-report.md'));
    expect(report).toContain('| READY | 2 |');
    expect(report).toContain('The crew worked through the queue.');
    const log = readText(join(folder, 'events.jsonl'));
    const trace = readText(join(folder, 'omega-trace.json'));
    expect(Array.isArray(JSON.parse(trace))).toBe(true);
    expect(fileExists(join(target.stateDir, CLI_NIGHT, 'runs.sqlite'))).toBe(true);
    expect(text + report + log + trace).not.toContain(KEY);
    // No webhook is set.
    expect(fileExists(join(folder, 'morning-report.html'))).toBe(true);
    expect(target.sender.posts).toEqual([]);
    expect(log).not.toContain('discord');
  });

  it('spreads the work over several Scout rounds of at most MAX_TASKS_PER_SCOUT issues', async () => {
    const target = await aNight({ MAX_TASKS_PER_SCOUT: '2' });
    const keys = ['AX-1', 'AX-2', 'AX-3', 'AX-4', 'AX-5'];
    target.sonar.setIssues(keys.map((key) => anApiIssue({ key })));

    const { text } = await target.run(['shift']);

    expect(text).toMatch(/^ {2}READY +5$/m);
    const rounds = (await target.crew().runLog.readAll())
      .filter(({ event }) => event === 'scout.selected')
      .map(({ ts, data }) => [Date.parse(ts) - NOW.getTime(), data.queued]);
    expect(rounds.slice(0, 4)).toEqual([
      [0, ['AX-1', 'AX-2']],
      [30 * 60_000, ['AX-3', 'AX-4']],
      [60 * 60_000, ['AX-5']],
      [90 * 60_000, []],
    ]);
  });

  it('pushes nothing and opens no pull request with --dry-run, and keeps its files apart', async () => {
    const webhook = 'https://discord.example/api/webhooks/1/x';
    const target = await aNight({ AUTO_MERGE: 'true', DISCORD_WEBHOOK_URL: webhook });

    const { exitCode, text } = await target.run(['shift', '--dry-run']);

    expect(exitCode).toBe(0);
    expect(text).toMatch(/^ {2}FIXED +2$/m);
    expect(await target.repo.originBranches()).toEqual(['main']);
    const gh = target.fakes.calls().filter(({ bin }) => bin === 'gh');
    expect(new Set(gh.map(({ args }) => args.slice(0, 2).join(' ')))).toEqual(new Set(['pr list']));
    // Two fixes, and once the commit both were made on, for its test counts.
    expect(target.fakes.calls().filter(({ bin }) => bin === 'mvn')).toHaveLength(3);
    expect(fileExists(join(target.runsDir, CLI_NIGHT))).toBe(false);
    expect(fileExists(join(target.runsDir, `${CLI_NIGHT}-dry-run`, 'morning-report.md'))).toBe(
      true,
    );
    expect(fileExists(join(target.stateDir, `${CLI_NIGHT}-dry-run`, 'ledger.json'))).toBe(true);
    expect(target.sender.posts).toEqual([]);
  });

  it('says what it does before it starts, with the warning about the missing sandbox', async () => {
    const target = await aNight({ MAX_TASKS_PER_NIGHT: '1' });
    const printed: string[] = [];

    await target.run(['shift', '--dry-run'], {}, (text) => {
      printed.push(text);
    });

    expect(printed).toHaveLength(1);
    expect(printed[0]).toContain(`Night ${CLI_NIGHT}-dry-run: the shift takes new work until`);
    expect(printed[0]).toContain('nothing is pushed');
    expect(printed[0]).toContain("Warning: the target's tests run directly on this machine");
  });

  describe('with the Docker sandbox', () => {
    const ANSWERS = [
      { args: ['version'], exitCode: 0, stdout: '27.0.3' },
      { args: ['image', 'inspect'], exitCode: 0 },
    ];
    const docker = (target: CliWorld) => ({
      TEST_SANDBOX: undefined,
      MAVEN_REPO_LOCAL: target.mavenDir,
    });

    it('runs the tests only in containers, without the warning', async () => {
      const target = await aNight();
      const rules = [...ANSWERS, { args: ['rm'], exitCode: 0 }, { args: ['run'], exitCode: 0 }];
      target.fakes.setScenario('docker', { rules });
      const printed: string[] = [];

      const { text } = await target.run(['shift'], docker(target), (line) => {
        printed.push(line);
      });

      expect(text).toMatch(/^ {2}READY +2$/m);
      const calls = target.fakes.calls();
      expect(calls.filter(({ bin }) => bin === 'mvn')).toEqual([]);
      const runs = calls.filter(({ bin, args }) => bin === 'docker' && args[0] === 'run');
      // Two fixes, and once the commit both were made on, for its test counts.
      expect(runs).toHaveLength(3);
      expect(runs.every(({ args }) => args.includes('none'))).toBe(true);
      expect(printed.join('\n')).not.toContain('Warning');
    });

    it('waits when Docker stops in the middle of the night, and goes on with the same fix', async () => {
      const target = await aNight({ MAX_CONSECUTIVE_FAILURES: '1' });
      const stopped = { exitCode: 1, stderr: 'error during connect' };
      const rules = [
        { args: ['version'], times: 1, exitCode: 0, stdout: '27.0.3' },
        { args: ['version'], times: 3, ...stopped },
        { args: ['version'], exitCode: 0, stdout: '27.0.3' },
        { args: ['image', 'inspect'], exitCode: 0 },
        { args: ['rm'], exitCode: 0 },
        { args: ['run'], times: 1, exitCode: 125, stderr: 'unexpected EOF' },
        { args: ['run'], exitCode: 0 },
      ];
      target.fakes.setScenario('docker', { rules });

      const { exitCode, text } = await target.run(['shift'], docker(target));

      expect(exitCode).toBe(0);
      expect(text).toMatch(/^ {2}READY +2$/m);
      expect(target.fakes.calls().filter(({ bin }) => bin === 'tirion')).toHaveLength(2);
      const events = await target.crew().runLog.readAll();
      expect(events.find(({ event }) => event === 'shift.continued')?.data).toEqual({
        downMs: 15_000,
        services: ['docker'],
      });
    });

    it('does not start, or pay for anything, when Docker is stopped', async () => {
      const target = await aNight();
      const rules = [{ args: [], exitCode: 1, stderr: 'error during connect' }];
      target.fakes.setScenario('docker', { rules });

      const { exitCode, text } = await target.run(['shift'], docker(target));

      expect(exitCode).toBe(1);
      expect(text).toMatch(/^The shift did not start: /);
      expect(text).toContain('docker: Docker does not answer');
      expect(target.model.requests()).toEqual([]);
      expect(fileExists(target.stateDir)).toBe(false);
    });
  });

  it('still gives a report and exit code 1 when every model call fails', async () => {
    world = await CliWorld.create({ MAX_CONSECUTIVE_FAILURES: '1' });
    world.sonar.setIssues([anApiIssue({ key: 'AX-1' })]);

    const { exitCode, text } = await world.run(['shift']);

    expect(exitCode).toBe(1);
    expect(text).toContain('MAX_CONSECUTIVE_FAILURES failures in a row');
    expect(text).toContain('MODEL_FAILED');
    const report = readText(join(world.runsDir, CLI_NIGHT, 'morning-report.md'));
    expect(report).toContain('The Reporter wrote no text for this night');
  });

  it('refuses to start without the key of a model, before it creates anything', async () => {
    world = await CliWorld.create();

    const { exitCode, text } = await world.run(['shift'], { OPENAI_API_KEY: undefined });

    expect(exitCode).toBe(1);
    expect(text).toContain('OPENAI_API_KEY');
    expect(fileExists(world.stateDir)).toBe(false);
  });
});
