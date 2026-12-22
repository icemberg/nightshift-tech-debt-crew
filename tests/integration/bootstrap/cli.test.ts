import { join } from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { runCli, type CliResult } from '../../../src/bootstrap/cli.ts';
import { FixTask } from '../../../src/domain/model/fix-task.ts';
import { SPEND_EVENT } from '../../../src/domain/policies/budget.ts';
import { ProcessRunner } from '../../../src/infrastructure/process/process-runner.ts';
import { aPullRequest, writeGitHub } from '../../support/bin/fake-github.ts';
import { CLI_NIGHT, CliWorld } from '../../support/cli-world.ts';
import { NOW } from '../../support/domain.ts';
import { fileExists, removeTree, writeText } from '../../support/harness-fs.ts';
import { anApiIssue } from '../../support/sonar.ts';
import { aSafeIssue } from '../../support/use-case-world.ts';

const ORIGIN = 'https://github.com/icemberg/sample-java.git';
const TOOLS = ['tirion', 'git', 'gh', 'mvn'];
const SETTINGS_CHECKS = ['target repository', 'SonarQube project', 'task ledger', 'run logs'];

/** The rows of doctor: [status, name, detail]. */
function rowsOf({ text }: CliResult): readonly (readonly string[])[] {
  return text.split('\n').map((line) => {
    const [status = '', name = '', ...detail] = line.split(/ {2,}/);
    return [status, name, detail.join('  ')];
  });
}

function namesWith(status: string, result: CliResult): readonly (string | undefined)[] {
  return rowsOf(result)
    .filter((row) => row[0] === status)
    .map((row) => row[1]);
}

describe('the command line', { timeout: 60_000 }, () => {
  let world: CliWorld;

  beforeAll(async () => {
    world = await CliWorld.create();
  }, 60_000);

  beforeEach(() => {
    world.sonar.setIssues([]);
    removeTree(world.runsDir);
    removeTree(world.stateDir);
  });

  afterAll(async () => {
    await world.close();
  });

  describe('doctor', () => {
    // Only doctor may see this address: it reads it, while the dry run would ask the real GitHub.
    beforeAll(() => world.setOrigin(ORIGIN));
    afterAll(() => world.setOrigin(world.repo.originDir));

    it('prints one line per check and exits 0 when all is well', async () => {
      const result = await world.run(['doctor'], { MAVEN_REPO_LOCAL: world.mavenDir });

      expect(result.exitCode).toBe(0);
      expect(namesWith('OK', result)).toEqual([
        'settings',
        'OPENAI_API_KEY',
        ...TOOLS,
        ...SETTINGS_CHECKS,
        'Maven repository',
      ]);
      expect(rowsOf(result)).toContainEqual(['OK', 'mvn', 'Apache Maven 3.9.6']);
      expect(world.fakes.calls().at(-1)?.args).toEqual([
        `-Dmaven.repo.local=${world.mavenDir}`,
        '--version',
      ]);
    });

    it('warns that tests run without a sandbox, which does not fail it', async () => {
      expect(namesWith('WARN', await world.run(['doctor']))).toEqual(['test sandbox']);
    });

    it.each(TOOLS)('reports that %s is missing and still runs the other checks', async (tool) => {
      const nothing = new ProcessRunner({ env: { PATH: '' } });
      const { runner } = world.platform;
      const platform = {
        ...world.platform,
        runner: {
          run: (request: Parameters<typeof runner.run>[0]) =>
            request.command === tool ? nothing.run(request) : runner.run(request),
        },
      };

      const result = await runCli(['doctor'], world.env, platform);

      const missing = `${tool} was not found in any PATH folder`;
      expect(result.exitCode).toBe(1);
      expect(rowsOf(result)).toContainEqual(['FAIL', tool, missing]);
      // The target repository is read with git.
      expect(namesWith('FAIL', result)).toEqual(
        tool === 'git' ? ['git', 'target repository'] : [tool],
      );
    });

    it.each([
      ['target repository', { TARGET_REPO_SLUG: 'someone/else' }],
      ['SonarQube project', { SONAR_TOKEN: 'another-token' }],
      ['SonarQube project', { SONAR_PROJECT_KEY: 'icemberg_missing' }],
    ])('fails the %s with %j alone', async (name, settings) => {
      const result = await world.run(['doctor'], settings);

      expect(result.exitCode).toBe(1);
      expect(namesWith('FAIL', result)).toEqual([name]);
    });

    it.each([
      ['task ledger', 'STATE_DIR'],
      ['run logs', 'RUNS_DIR'],
      ['Maven repository', 'MAVEN_REPO_LOCAL'],
    ])('fails when the folder of the %s cannot be written', async (name, variable) => {
      const file = join(world.repo.root, 'file.txt');
      writeText(file, 'x');

      const result = await world.run(['doctor'], { [variable]: join(file, 'folder') });

      expect(result.exitCode).toBe(1);
      expect(namesWith('FAIL', result)).toEqual([name]);
    });

    it('names each wrong setting, checks the tools and skips what needs settings', async () => {
      const settings = { SONAR_TOKEN: undefined, MAX_SEVERITY: 'BLOCKER' };

      const result = await world.run(['doctor'], settings);

      expect(result.exitCode).toBe(1);
      expect(rowsOf(result).slice(0, 2)).toEqual([
        ['FAIL', 'SONAR_TOKEN', 'is required'],
        ['FAIL', 'MAX_SEVERITY', 'must be one of INFO, MINOR, MAJOR, CRITICAL'],
      ]);
      expect(namesWith('OK', result)).toEqual(['OPENAI_API_KEY', ...TOOLS]);
      expect(namesWith('SKIP', result)).toEqual(SETTINGS_CHECKS);
    });

    it.each([
      ['alone', {}, []],
      ['next to another wrong setting', { MAX_SEVERITY: 'BLOCKER' }, ['MAX_SEVERITY']],
    ])('shows each needed model key as present or missing, %s', async (_what, wrong, failed) => {
      const settings = {
        ...wrong,
        SCOUT_MODEL: 'zai:glm-4.6',
        MODEL_PRICES: 'openai:gpt-4.1=2/8,zai:glm-4.6=1/2',
      };

      const result = await world.run(['doctor'], settings);

      expect(result.exitCode).toBe(1);
      expect(namesWith('FAIL', result)).toEqual([...failed, 'ZAI_API_KEY']);
      expect(rowsOf(result)).toContainEqual(['FAIL', 'ZAI_API_KEY', 'missing']);
      expect(rowsOf(result)).toContainEqual(['OK', 'OPENAI_API_KEY', 'present']);
      expect(result.text).not.toContain(world.env.OPENAI_API_KEY);
    });

    describe('with a model of aicredits', () => {
      const AICREDITS = {
        SCOUT_MODEL: 'aicredits:openai/gpt-6-luna',
        REPORTER_MODEL: 'aicredits:anthropic/claude-haiku-5.5',
        AICREDITS_API_KEY: 'the-aicredits-key',
        MODEL_PRICES:
          'openai:gpt-4.1=2/8,aicredits:openai/gpt-6-luna=1/4,aicredits:anthropic/claude-haiku-5.5=1/5',
      };

      it.each([
        [99.99, 'OK', '₹99.99'],
        [59.99, 'WARN', '₹59.99, below ₹60: the wallet may run out during the night'],
      ])('shows a balance of %d, which does not fail it', async (rupees, status, detail) => {
        world.model.setBalance(rupees);

        const result = await world.run(['doctor'], AICREDITS);

        expect(result.exitCode).toBe(0);
        expect(rowsOf(result)).toContainEqual(['OK', 'AICREDITS_API_KEY', 'present']);
        expect(rowsOf(result)).toContainEqual([status, 'aicredits balance', detail]);
        expect(result.text).not.toContain(AICREDITS.AICREDITS_API_KEY);
      });

      it.each([401, 402])('fails when the credits answer HTTP %i', async (status) => {
        world.model.answerCredits(status, { error: { message: 'no', type: 'x', code: status } });

        const result = await world.run(['doctor'], AICREDITS);

        expect(result.exitCode).toBe(1);
        expect(namesWith('FAIL', result)).toEqual(['aicredits balance']);
      });

      it('says only that the key is missing when it is, and asks for no balance', async () => {
        const before = world.model.creditsRequests().length;

        const result = await world.run(['doctor'], { ...AICREDITS, AICREDITS_API_KEY: ' ' });

        expect(namesWith('FAIL', result)).toEqual(['AICREDITS_API_KEY']);
        expect(world.model.creditsRequests()).toHaveLength(before);
      });
    });

    it('asks aicredits for nothing when no model uses it, also with a key', async () => {
      const before = world.model.creditsRequests().length;

      const result = await world.run(['doctor'], { AICREDITS_API_KEY: 'the-aicredits-key' });

      expect(result.text).not.toContain('aicredits');
      expect(world.model.creditsRequests()).toHaveLength(before);
    });

    it('fails when a model in use has no price', async () => {
      const result = await world.run(['doctor'], { MODEL_PRICES: undefined });

      expect(result.exitCode).toBe(1);
      expect(namesWith('FAIL', result)).toEqual(['MODEL_PRICES']);
    });
  });

  describe('with the Docker sandbox', () => {
    const ANSWERS = { args: ['version'], exitCode: 0, stdout: '27.0.3\n' };
    const HAS_IMAGE = { args: ['image', 'inspect'], exitCode: 0, stdout: 'sha256:abc\n' };
    const STOPPED = { args: [], exitCode: 1, stderr: 'error during connect' };
    const NO_IMAGE = { args: ['image', 'inspect'], exitCode: 1, stderr: 'No such image: maven' };
    const docker = () => ({ TEST_SANDBOX: undefined, MAVEN_REPO_LOCAL: world.mavenDir });

    describe('doctor', () => {
      beforeAll(() => world.setOrigin(ORIGIN));
      afterAll(() => world.setOrigin(world.repo.originDir));

      it('checks Docker and the image instead of mvn, with no warning', async () => {
        world.fakes.setScenario('docker', { rules: [ANSWERS, HAS_IMAGE] });

        const result = await world.run(['doctor'], docker());

        expect(result.exitCode).toBe(0);
        expect(rowsOf(result)).toContainEqual(['OK', 'docker', 'server 27.0.3 is running']);
        expect(namesWith('OK', result)).toContain('test image');
        expect(namesWith('OK', result)).not.toContain('mvn');
        expect(namesWith('WARN', result)).toEqual([]);
      });

      it.each([
        ['Docker is stopped', [STOPPED], ['docker', 'test image']],
        ['the image is missing', [ANSWERS, NO_IMAGE], ['test image']],
      ])('fails when %s', async (_what, rules, failed) => {
        world.fakes.setScenario('docker', { rules });

        const result = await world.run(['doctor'], docker());

        expect(result.exitCode).toBe(1);
        expect(namesWith('FAIL', result)).toEqual(failed);
      });

      it('checks Docker with invalid settings too', async () => {
        world.fakes.setScenario('docker', { rules: [STOPPED] });

        const result = await world.run(['doctor'], { ...docker(), MAX_SEVERITY: 'BLOCKER' });

        expect(namesWith('FAIL', result)).toEqual(['MAX_SEVERITY', 'docker', 'test image']);
      });
    });

    describe('prefetch', () => {
      const REMOVED = { args: ['rm'], exitCode: 0 };

      it('fetches what the tests need and exits 0', async () => {
        const rules = [HAS_IMAGE, REMOVED, { args: ['run'], exitCode: 0 }];
        world.fakes.setScenario('docker', { rules });
        const printed: string[] = [];

        const result = await world.run(['prefetch'], docker(), (text) => {
          printed.push(text);
        });

        expect(result).toEqual({
          exitCode: 0,
          text: `Ready: the image and ${world.mavenDir} hold what the tests need offline`,
        });
        expect(printed[0]).toContain('several minutes');
        expect(world.fakes.calls().at(-1)?.args).toContain('bridge');
      });

      it('exits 1 with the first error of Maven', async () => {
        const stdout =
          '[INFO] BUILD FAILURE\n[ERROR] Unknown host repo.maven.apache.org\n[ERROR] Help';
        const rules = [HAS_IMAGE, REMOVED, { args: ['run'], exitCode: 1, stdout }];
        world.fakes.setScenario('docker', { rules });

        const { exitCode, text } = await world.run(['prefetch'], docker());

        expect(exitCode).toBe(1);
        expect(text).toMatch(
          /^Failed \(PREFETCH_FAILED\): .*Unknown host repo\.maven\.apache\.org$/,
        );
      });

      it('has nothing to do without the sandbox', async () => {
        const before = world.fakes.calls().length;

        const { exitCode, text } = await world.run(['prefetch']);

        expect(exitCode).toBe(0);
        expect(text).toContain('TEST_SANDBOX=local');
        expect(world.fakes.calls()).toHaveLength(before);
      });
    });
  });

  describe('scout --dry-run', () => {
    it('lists what would be queued and why the rest is left out', async () => {
      world.sonar.setIssues([
        anApiIssue({ key: 'AX-1' }),
        anApiIssue({ key: 'AX-22', severity: 'INFO', effort: '1h', line: undefined }),
        anApiIssue({ key: 'AX-22', severity: 'INFO', effort: '10min', line: undefined }),
        anApiIssue({ key: 'AX-3', severity: 'BLOCKER' }),
      ]);

      expect(await world.run(['scout', '--dry-run'])).toEqual({
        exitCode: 0,
        text: [
          `Night ${CLI_NIGHT}, dry run: nothing is queued or changed`,
          'AX-1   java:S1118  MAJOR  5 min   src/main/java/App.java:10',
          'AX-22  java:S1118  INFO   10 min  src/main/java/App.java',
          'Candidates: 2. Left out: 2 refused by the policy, 0 already in the ledger, 0 already on GitHub, 0 waiting for a human, 0 of a rule left out tonight, 0 over MAX_TASKS_PER_SCOUT, 0 over MAX_TASKS_PER_NIGHT',
        ].join('\n'),
      });
    });

    it('lists only what one Scout round may queue, and counts the rest', async () => {
      world.sonar.setIssues(['AX-1', 'AX-2', 'AX-3'].map((key) => anApiIssue({ key })));
      const caps = { MAX_TASKS_PER_SCOUT: '1', MAX_TASKS_PER_NIGHT: '2' };

      const { text } = await world.run(['scout', '--dry-run'], caps);

      expect(text).toContain('Candidates: 1.');
      expect(text).toContain('1 over MAX_TASKS_PER_SCOUT, 1 over MAX_TASKS_PER_NIGHT');
    });

    it('changes no file or branch, and only reads from GitHub and SonarQube', async () => {
      const state = (): Promise<unknown[]> =>
        Promise.all([
          world.repo.originBranches(),
          world.repo.git(['status', '--porcelain', '--ignored']),
          world.repo.git(['for-each-ref']),
          world.repo.git(['rev-parse', 'HEAD']),
        ]);
      const before = await state();
      const callsBefore = world.fakes.calls().length;
      world.sonar.setIssues([anApiIssue()]);

      await world.run(['scout', '--dry-run']);

      expect(await state()).toEqual(before);
      const calls = world.fakes.calls().slice(callsBefore);
      expect(calls.map(({ bin, args }) => [bin, ...args.slice(0, 2)])).toEqual([
        ['gh', 'pr', 'list'],
      ]);
      expect(fileExists(world.runsDir)).toBe(false);
      expect(fileExists(world.stateDir)).toBe(false);
      expect(world.sonar.requests().every(({ method }) => method === 'GET')).toBe(true);
    });

    it('leaves out what this night has already queued', async () => {
      world.sonar.setIssues([anApiIssue({ key: 'AX-1' })]);
      await world.crew().scoutIssues.execute();

      const { text } = await world.run(['scout', '--dry-run']);

      expect(text).toContain('Candidates: 0.');
      expect(text).toContain('1 already in the ledger');
    });

    it('leaves out what an earlier night left on GitHub', async () => {
      const branch = 'refs/heads/nightshift/AX-1';
      await world.repo.git(['push', '--quiet', 'origin', `main:${branch}`]);
      const pullRequests = [aPullRequest({ branch: 'nightshift/AX-2' })];
      writeGitHub(world.fakes.dir, { heads: {}, pullRequests });
      world.sonar.setIssues(['AX-1', 'AX-2', 'AX-3'].map((key) => anApiIssue({ key })));

      const { text } = await world.run(['scout', '--dry-run']);
      writeGitHub(world.fakes.dir, { heads: {}, pullRequests: [] });
      await world.repo.git(['push', '--quiet', 'origin', '--delete', branch]);

      expect(text).toContain('\nAX-3  ');
      expect(text).toContain('Candidates: 1.');
      expect(text).toContain('2 already on GitHub');
    });

    it('exits 1 when the remote cannot be asked', async () => {
      await world.setOrigin(join(world.repo.root, 'gone.git'));
      const { exitCode, text } = await world.run(['scout', '--dry-run']);
      await world.setOrigin(world.repo.originDir);

      expect(exitCode).toBe(1);
      expect(text).toMatch(/^Failed \(GIT_REMOTE_NOT_FOUND\): /);
    });

    it('says so when there are no issues at all, or no budget is left', async () => {
      const empty = await world.run(['scout', '--dry-run']);
      const data = { id: 'a', usd: 2 };
      await world.crew().runLog.append({ level: 'info', event: SPEND_EVENT, data });
      const spent = await world.run(['scout', '--dry-run']);

      expect(empty.text).toContain('No open issues of the rules in ALLOWED_RULES.');
      expect(empty.text).toContain('run doctor');
      expect(spent.text).toContain('already spent MAX_RUN_USD');
    });

    it('exits 1 with the reason when SonarQube refuses, or a setting is wrong', async () => {
      const refused = await world.run(['scout', '--dry-run'], { SONAR_TOKEN: 'another-token' });
      const invalid = await world.run(['scout', '--dry-run'], { MAX_RUN_USD: 'lots' });

      expect(refused).toEqual({
        exitCode: 1,
        text: 'Failed (HTTP_AUTH): sonar.issues: the server answered HTTP 401; check the token',
      });
      expect(invalid).toEqual({
        exitCode: 1,
        text: 'Invalid settings:\nMAX_RUN_USD  must be a number',
      });
    });
  });

  describe('report', () => {
    it('shows the numbers of the night and who needs a human', async () => {
      const { ledger, runLog } = world.crew();
      const queued = FixTask.queue(aSafeIssue('AX-1'), { maxAttempts: 2, now: NOW });
      const stuck = FixTask.queue(aSafeIssue('AX-2'), { maxAttempts: 2, now: NOW });
      await ledger.save(queued);
      await ledger.save(stuck.transition({ type: 'escalate', reason: 'merge\nconflict' }, NOW));
      const data = { id: 'a', usd: 1.25, coveredUsd: 1 };
      await runLog.append({ level: 'info', event: SPEND_EVENT, data });
      await runLog.append({ level: 'info', event: 'shift.resumed', data: {} });

      expect(await world.run(['report'])).toEqual({
        exitCode: 0,
        text: [
          `Night ${CLI_NIGHT}`,
          'Tasks                            2',
          '  QUEUED                         1',
          '  NEEDS_HUMAN                    1',
          'Started                          2026-01-01 22:00 UTC',
          'Ended                            2026-01-01 22:00 UTC',
          'Duration                         0 s',
          'Recovered crashes                1',
          'Spend, full estimate             $1.2500',
          'Spend covered by a subscription  $1.0000',
          'Spend, billable                  $0.2500',
          'Needs a human',
          '  java:S1118, 1 issue: Add a private constructor to hide the implicit public one.',
          '    AX-2  merge conflict',
        ].join('\n'),
      });
    });

    it('shows another night when it is given a date', async () => {
      await world.crew('2026-02-02').runLog.append({ level: 'info', event: 'x', data: {} });

      const other = await world.run(['report', '2026-02-02']);
      const tonight = await world.run(['report']);

      expect(other.exitCode).toBe(0);
      expect(other.text).toMatch(/^Night 2026-02-02\nTasks +0$/);
      expect(tonight).toEqual({ exitCode: 1, text: `Night ${CLI_NIGHT}: nothing was recorded` });
    });

    it('exits 1 when the ledger is corrupt', async () => {
      writeText(join(world.stateDir, CLI_NIGHT, 'ledger.json'), '{');

      const { exitCode, text } = await world.run(['report']);

      expect(exitCode).toBe(1);
      expect(text).toMatch(/^Failed \(LEDGER_CORRUPT\): /);
    });
  });

  it.each([
    [],
    ['shift', 'now'],
    ['shift', '--dry-run', 'now'],
    ['doctor', 'now'],
    ['prefetch', 'now'],
    ['scout'],
    ['scout', '--dry-run', 'now'],
    ['report', '../../secrets'],
    ['report', '2026-1-1'],
    ['report', '2026-01-01', '2026-01-02'],
    ['describe-prs'],
    ['describe-prs', '--apply'],
    ['describe-prs', '2026-01-01'],
    ['describe-prs', '--night', '../../x'],
    ['describe-prs', '--night', '2026-01-01', '--now'],
    ['describe-prs', '--night', '2026-01-01', '--apply', '--apply'],
  ])('refuses the arguments %j %j %j with its usage and exit code 2', async (...args: string[]) => {
    const { exitCode, text } = await world.run(args);

    expect(exitCode).toBe(2);
    expect(text).toMatch(/^Usage: /);
    expect(fileExists(world.stateDir)).toBe(false);
  });

  it('reports an error it did not expect without a stack', async () => {
    const clock = {
      wait: () => Promise.resolve(),
      now: () => {
        throw new Error('no clock');
      },
    };

    const result = await runCli(['report'], world.env, { ...world.platform, clock });

    expect(result).toEqual({ exitCode: 1, text: 'Failed: no clock' });
  });
});
