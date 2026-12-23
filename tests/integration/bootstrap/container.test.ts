import { join, resolve } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { createPlatform } from '../../../src/bootstrap/container.ts';
import { createCrew } from '../../../src/bootstrap/create-crew.ts';
import { fixOptions, scoutOptions, verifyOptions } from '../../../src/bootstrap/options.ts';
import { loadConfig } from '../../../src/config/schema.ts';
import type { ChangedFile } from '../../../src/domain/policies/fix-limits.ts';
import { SystemClock } from '../../../src/infrastructure/clock/system-clock.ts';
import { readGitHub, writeGitHub } from '../../support/bin/fake-github.ts';
import { canaryMarker } from '../../support/canary-secrets.ts';
import { CLI_NIGHT, CliWorld } from '../../support/cli-world.ts';
import { validConfigEnv } from '../../support/config-env.ts';
import { anIssue } from '../../support/domain.ts';
import { fileExists, readText } from '../../support/harness-fs.ts';
import { anApiIssue } from '../../support/sonar.ts';
import { INSTRUCTIONS, tirionResult } from '../../support/tirion.ts';
import { APP, APP_FIXED } from '../../support/use-case-world.ts';

function aFile(path: string, linesAdded: number): ChangedFile {
  const lines = { linesAdded, linesDeleted: 0, addedLines: [], removedLines: [], hunks: [] };
  return { path, status: 'added', kind: 'regular', binary: false, ...lines };
}

describe('the options of the use cases', () => {
  const config = loadConfig(
    validConfigEnv({
      TARGET_DEFAULT_BRANCH: 'trunk',
      ALLOWED_RULES: 'java:S1118',
      ALLOWED_TYPES: 'BUG',
      MAX_SEVERITY: 'MAJOR',
      MAX_EFFORT_MINUTES: '11',
      EXCLUDED_PATHS: 'gen',
      MAX_FILES_PER_FIX: '1',
      MAX_LINES_PER_FIX: '7',
      MAX_TASKS_PER_NIGHT: '4',
      MAX_TASKS_PER_SCOUT: '2',
      MAX_ATTEMPTS_PER_TASK: '3',
      MAX_RUN_USD: '1.5',
      GATE_TIMEOUT_MINUTES: '12',
      MAX_UNTRUSTED_TEXT_CHARS: '500',
      AUTO_MERGE: 'true',
    }),
  );

  it('give the Scout its caps and the safe-issue policy', () => {
    const { policy, ...caps } = scoutOptions(config);
    const safe = anIssue({ type: 'BUG', severity: 'MAJOR', effortMinutes: 11 });

    expect(caps).toEqual({
      maxTasksPerNight: 4,
      maxTasksPerScout: 2,
      maxAttemptsPerTask: 3,
      maxRunUsd: 1.5,
    });
    expect(policy.isSatisfiedBy(safe)).toBe(true);
    for (const unsafe of [
      { rule: 'java:S1' },
      { type: 'CODE_SMELL' },
      { severity: 'CRITICAL' },
      { effortMinutes: 12 },
      { component: 'gen/A.java' },
    ] as const) {
      expect(policy.isSatisfiedBy({ ...safe, ...unsafe })).toBe(false);
    }
  });

  it('give FixIssue its limits', () => {
    const { fixLimits, maxRunUsd, maxUntrustedTextChars } = fixOptions(config);
    const tooMuch = { files: [aFile('gen/A.java', 8), aFile('src/B.java', 0)] };

    expect({ maxRunUsd, maxUntrustedTextChars }).toEqual({
      maxRunUsd: 1.5,
      maxUntrustedTextChars: 500,
    });
    expect(fixLimits.check({ files: [aFile('src/A.java', 7)] })).toEqual([]);
    expect(new Set(fixLimits.check(tooMuch).map(({ rule }) => rule))).toEqual(
      new Set(['TOO_MANY_FILES', 'TOO_MANY_LINES', 'EXCLUDED_PATH']),
    );
  });

  it('give VerifyFix its branch, its deadline and the merge switch', () => {
    const url = 'https://sonarcloud.io';
    expect(verifyOptions(config, url, true)).toMatchObject({ dryRun: true });
    expect(verifyOptions(config, url, false)).toEqual({
      defaultBranch: 'trunk',
      project: { baseUrl: url, projectKey: config.SONAR_PROJECT_KEY },
      gateTimeoutMinutes: 12,
      autoMerge: true,
      dryRun: false,
      maxUntrustedTextChars: 500,
    });
  });
});

describe('createPlatform', () => {
  it('uses the system clock and the real SonarQube Cloud and aicredits', () => {
    const platform = createPlatform({});

    expect(platform.clock).toBeInstanceOf(SystemClock);
    expect(platform.timeZone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect(platform.sonarUrl).toBe('https://sonarcloud.io');
    expect(platform.aicreditsUrl).toBe('https://api.aicredits.in/v1');
    expect(platform.program).toMatchObject({ node: process.execPath, args: process.execArgv });
    expect(platform.program.script).toMatch(/bootstrap[/\\]main\.ts$/);
  });
});

describe('the wired crew', { timeout: 120_000 }, () => {
  let world: CliWorld | undefined;

  afterEach(async () => {
    await world?.close();
    world = undefined;
  });

  it('takes an issue from SonarQube to a verified pull request', async () => {
    const mavenDir = resolve('/m2');
    world = await CliWorld.create({
      MAVEN_REPO_LOCAL: mavenDir,
      TIRION_TIMEOUT_SECONDS: '120',
      TIRION_MAX_MODEL_REQUESTS: '7',
      FIXER_TIRION_PROFILE: 'some_profile',
      FIXER_TIRION_MODEL: 'some-model',
    });
    const writeFiles = { [APP]: APP_FIXED };
    world.fakes.setScenario('tirion', {
      rules: [{ args: [], exitCode: 0, stdout: tirionResult(), writeFiles }],
    });
    world.sonar.setIssues([anApiIssue({ key: 'AX-1' })]);
    const crew = world.crew();

    await crew.scoutIssues.execute();
    const fix = await crew.fixIssue.execute({ key: 'AX-1', brief: 'Fix it.', attempt: 1 });
    const sha = fix.commitSha ?? '';
    world.sonar.analyse(1, { sha, status: 'PASSED', failedConditions: [] });
    const verified = await crew.verifyFix.execute({ key: 'AX-1' });
    const summary = await crew.buildNightSummary.execute();
    await crew.publishReport.execute({ shiftDate: CLI_NIGHT, narrative: 'One fix is ready.' });

    expect(fix).toMatchObject({ status: 'FIXED', outcome: 'COMMITTED' });
    expect(verified).toMatchObject({
      status: 'READY',
      pullRequestUrl: 'https://github.com/icemberg/sample-java/pull/1',
    });
    expect(await world.repo.originSha('nightshift/AX-1')).toBe(sha);
    expect(summary).toMatchObject({ totalTasks: 1, spend: { billableUsd: 0.00351 } });
    const report = readText(join(world.runsDir, CLI_NIGHT, 'morning-report.md'));
    expect(report).toContain('| READY | 1 |');
    expect(report).toContain('- fixer: openai:gpt-4.1, prompt version 4');
    const calls = world.fakes.calls();
    const tirion = calls.find(({ bin }) => bin === 'tirion');
    const mvn = calls.find(({ bin }) => bin === 'mvn');
    expect(tirion?.input).toContain(INSTRUCTIONS.trim());
    expect(tirion?.args.join(' ')).toContain('--timeout 120 --max-model-requests 7');
    expect(tirion?.args.join(' ')).toContain('--build-base-model some-model');
    expect(mvn?.args).toContain(`-Dmaven.repo.local=${mavenDir}`);
  });

  it('does not pay again for a fix an earlier night published, until its branch is gone', async () => {
    world = await CliWorld.create();
    const { fakes, repo, sonar } = world;
    const writeFiles = { [APP]: APP_FIXED };
    fakes.setScenario('tirion', {
      rules: [{ args: [], exitCode: 0, stdout: tirionResult(), writeFiles }],
    });
    sonar.setIssues([anApiIssue({ key: 'AX-1' })]);
    const first = world.crew();
    await first.scoutIssues.execute();
    const fix = await first.fixIssue.execute({ key: 'AX-1', brief: 'Fix it.', attempt: 1 });
    sonar.analyse(1, { sha: fix.commitSha ?? '', status: 'PASSED', failedConditions: [] });
    await first.verifyFix.execute({ key: 'AX-1' });

    const withOpenPullRequest = await world.crew('2026-02-02').scoutIssues.execute();
    const { heads, pullRequests } = readGitHub(fakes.dir);
    const closed = pullRequests.map((pr) => ({ ...pr, state: 'CLOSED' as const }));
    writeGitHub(fakes.dir, { heads, pullRequests: closed });
    const withBranchOnly = await world.crew('2026-02-03').scoutIssues.execute();
    await repo.git(['push', '--quiet', 'origin', '--delete', 'nightshift/AX-1']);
    const withNeither = await world.crew('2026-02-04').scoutIssues.execute();

    expect(pullRequests).toMatchObject([{ branch: 'nightshift/AX-1', state: 'OPEN' }]);
    expect(withOpenPullRequest).toMatchObject({ queued: [], alreadyPublished: 1 });
    expect(withBranchOnly).toMatchObject({ queued: [], alreadyPublished: 1 });
    expect(withNeither).toMatchObject({ queued: ['AX-1'], alreadyPublished: 0 });
    expect(fakes.calls().filter(({ bin }) => bin === 'tirion')).toHaveLength(1);
  });

  it('leaves an issue that one night handed over out of the next, until SonarQube updates it', async () => {
    world = await CliWorld.create();
    const { sonar } = world;
    const issue = anApiIssue({ key: 'AX-1', updateDate: '2026-01-01T10:00:00+0000' });
    sonar.setIssues([issue]);
    const first = world.crew();
    await first.scoutIssues.execute();
    await first.escalateTask.execute({ key: 'AX-1', reason: 'Needs a design.' });

    const second = await world.crew('2026-02-02').scoutIssues.execute();
    sonar.setIssues([{ ...issue, updateDate: '2026-02-02T10:00:00+0000' }]);
    const third = await world.crew('2026-02-03').scoutIssues.execute();

    expect(second).toMatchObject({ queued: [], handedOver: 1 });
    expect(third).toMatchObject({ queued: ['AX-1'], handedOver: 0 });
    expect(fileExists(join(world.stateDir, 'handed-over.json'))).toBe(true);
  });

  it('keeps what a dry run hands over away from the real nights', async () => {
    world = await CliWorld.create();
    world.sonar.setIssues([anApiIssue({ key: 'AX-1' })]);
    const night = `${CLI_NIGHT}-dry-run`;
    const dry = createCrew(loadConfig(world.env), world.platform, night, { dryRun: true });
    await dry.scoutIssues.execute();
    await dry.escalateTask.execute({ key: 'AX-1', reason: 'Needs a design.' });

    expect(await world.crew().scoutIssues.execute()).toMatchObject({ queued: ['AX-1'] });
    expect(fileExists(join(world.stateDir, 'handed-over.json'))).toBe(false);
  });

  it('keeps the ledger and the log of each night apart, without secrets', async () => {
    const token = canaryMarker('sonar');
    world = await CliWorld.create({ SONAR_TOKEN: token });
    world.sonar.setIssues([anApiIssue({ key: 'AX-1' })]);

    await world.crew().scoutIssues.execute();
    await world.crew().runLog.append({ level: 'info', event: 'test', data: { text: token } });

    const log = readText(join(world.runsDir, CLI_NIGHT, 'events.jsonl'));
    expect(fileExists(join(world.stateDir, CLI_NIGHT, 'ledger.json'))).toBe(true);
    expect(log).toContain('scout.selected');
    expect(log).not.toContain(token);
    expect(await world.crew('2026-02-02').ledger.all()).toEqual([]);
  });
});
