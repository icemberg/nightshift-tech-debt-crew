import { afterEach, describe, expect, it } from 'vitest';

import { printable } from '../../src/bootstrap/output.ts';
import { FixTask } from '../../src/domain/model/fix-task.ts';
import { SecretRedactor } from '../../src/infrastructure/logging/secret-redactor.ts';
import { CANARY_PATTERN, CanarySecrets, canaryMarker } from '../support/canary-secrets.ts';
import { CliWorld } from '../support/cli-world.ts';
import { NOW } from '../support/domain.ts';
import { loadInjectionCorpus, renderPayload } from '../support/injections.ts';
import { SONAR_PROJECT, anApiIssue } from '../support/sonar.ts';
import { aSafeIssue } from '../support/use-case-world.ts';

const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

// Terminal tricks: clear the screen, go back over the line, fake a line, turn the text around.
const TERMINAL_TRICKS = [
  '\u001B[2J\u001B[H',
  'x\rOK  SonarQube project',
  'x\nOK  SonarQube project',
  'x\u2028OK',
  '\u202Egnp.exe',
  '\u009B31m',
];
const HOSTILE = [...TERMINAL_TRICKS, ...loadInjectionCorpus().map(renderPayload)];

describe('the output of the command line', { timeout: 60_000 }, () => {
  let world: CliWorld | undefined;

  afterEach(async () => {
    await world?.close();
    world = undefined;
  });

  it.each(HOSTILE.map((text) => [JSON.stringify(text).slice(0, 60), text]))(
    'keeps hostile text on its one line: %s',
    (_start, text) => {
      const output = printable([`before ${text} after`], new SecretRedactor([]));

      expect(output).toMatch(/^before /);
      expect(output).not.toMatch(UNPRINTABLE);
      expect(output.length).toBeLessThan(1_010);
    },
  );

  it('lets hostile paths and reasons add no line to a command', async () => {
    world = await CliWorld.create({
      MAX_TASKS_PER_NIGHT: '1000',
      MAX_TASKS_PER_SCOUT: '1000',
    });
    const issues = HOSTILE.map((text, n) =>
      anApiIssue({ key: `AX-${String(n)}`, component: `${SONAR_PROJECT}:src/${text}.java` }),
    );
    world.sonar.setIssues(issues);

    const scout = await world.run(['scout', '--dry-run']);
    const { ledger } = world.crew();
    for (const [n, reason] of HOSTILE.entries()) {
      const task = FixTask.queue(aSafeIssue(`AX-${String(n)}`), { maxAttempts: 2, now: NOW });
      await ledger.save(task.transition({ type: 'escalate', reason }, NOW));
    }
    const report = await world.run(['report']);

    const scoutLines = scout.text.split('\n').slice(1, -1);
    const reportLines = report.text.split('\n');
    // One problem, so one title above all of them.
    const [title, ...humanLines] = reportLines.slice(reportLines.indexOf('Needs a human') + 1);
    expect(scoutLines.length).toBeGreaterThan(TERMINAL_TRICKS.length);
    expect(scoutLines.every((line) => /^AX-\d+ +java:S1118 /.test(line))).toBe(true);
    expect(humanLines).toHaveLength(HOSTILE.length);
    const { message } = aSafeIssue();
    expect(title).toBe(`  java:S1118, ${String(HOSTILE.length)} issues: ${message}`);
    expect(humanLines.every((line) => /^ {4}AX-\d+ /.test(line))).toBe(true);
    expect([...scoutLines, ...humanLines].some((line) => UNPRINTABLE.test(line))).toBe(false);
  });

  it('never shows a secret, not even one a tool prints or an address holds', async () => {
    const secrets = CanarySecrets.create();
    const env = secrets.env();
    world = await CliWorld.create(env);
    const inAddress = canaryMarker('origin');
    const address = ['https://', `user:${inAddress}`, '@github.com/a/b.git'].join('');
    world.fakes.setScenario('mvn', {
      rules: [{ args: [], exitCode: 1, stderr: `token ${env.SONAR_TOKEN ?? ''}` }],
    });
    const invalid = { MAX_RUN_USD: canaryMarker('limit'), TARGET_REPO_SLUG: canaryMarker('slug') };

    const shown: string[] = [];
    for (const command of [['doctor'], ['scout', '--dry-run'], ['report'], ['shift']]) {
      // Only doctor reads the address without asking the network.
      await world.setOrigin(command[0] === 'doctor' ? address : world.repo.originDir);
      shown.push((await world.run(command)).text, (await world.run(command, invalid)).text);
      world.sonar.failNext(401, 1);
      shown.push((await world.run(command)).text);
    }

    const all = shown.join('\n');
    expect(all).toContain('token [redacted]');
    expect(secrets.leaksIn(all)).toEqual([]);
    expect(all).not.toMatch(CANARY_PATTERN);
  });
});
