import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createShiftLock } from '../../../src/bootstrap/container.ts';
import { loadConfig } from '../../../src/config/schema.ts';
import { readGitHub, writeGitHub } from '../../support/bin/fake-github.ts';
import { CLI_NIGHT, CliWorld } from '../../support/cli-world.ts';
import { honestCrew } from '../../support/honest-crew.ts';
import { anApiIssue } from '../../support/sonar.ts';
import { tirionResult } from '../../support/tirion.ts';
import { APP, APP_FIXED } from '../../support/use-case-world.ts';

const COMMAND = ['describe-prs', '--night', CLI_NIGHT];
const WRITES = /^(?:pr (?:edit|comment|close|merge|create)|label create)$/;

describe('describe-prs', { timeout: 60_000 }, () => {
  let world: CliWorld;

  // One night, whose pull request then gets the text an older crew gave it.
  beforeAll(async () => {
    world = await CliWorld.create({}, honestCrew);
    const writeFiles = { [APP]: APP_FIXED };
    world.fakes.setScenario('tirion', {
      rules: [{ args: [], exitCode: 0, stdout: tirionResult(), writeFiles }],
    });
    world.sonar.setIssues([anApiIssue({ key: 'AX-1' })]);
    world.passEveryGate();
    await world.run(['shift']);
    const state = readGitHub(world.fakes.dir);
    const pullRequests = state.pullRequests.map((pr) => ({ ...pr, title: 'old', body: 'old' }));
    writeGitHub(world.fakes.dir, { ...state, pullRequests });
  }, 180_000);

  afterAll(async () => {
    await world.close();
  });

  function writesSince(calls: number): readonly string[] {
    return world.fakes
      .calls()
      .slice(calls)
      .map(({ args }) => args.slice(0, 2).join(' '))
      .filter((call) => WRITES.test(call));
  }

  it('shows what it would change and writes nothing without --apply', async () => {
    const before = readGitHub(world.fakes.dir);
    const calls = world.fakes.calls().length;

    const { exitCode, text } = await world.run(COMMAND);

    expect(exitCode).toBe(0);
    expect(text.split('\n')).toEqual([
      `Night ${CLI_NIGHT}`,
      '#1  AX-1',
      '    title: old',
      '       ->  fix(App): add a private constructor [java:S1118]',
      '    body:  rewritten',
      '1 of 1 pull request would change',
      'Nothing was changed. Run it again with --apply to write this.',
    ]);
    expect(readGitHub(world.fakes.dir)).toEqual(before);
    expect(writesSince(calls)).toEqual([]);
  });

  it('writes nothing with --apply while a shift runs, but still shows the changes', async () => {
    const lock = createShiftLock(loadConfig(world.env), world.platform);
    await lock.acquire(CLI_NIGHT, () => undefined);
    const calls = world.fakes.calls().length;

    const applied = await world.run([...COMMAND, '--apply']);
    const shown = await world.run(COMMAND);
    await lock.release();

    expect(applied.exitCode).toBe(1);
    expect(applied.text).toMatch(/^Nothing was changed: a shift runs \(night /);
    expect(shown.text).toContain('1 of 1 pull request would change');
    expect(writesSince(calls)).toEqual([]);
  });

  it('writes with --apply, and nothing the second time', async () => {
    const first = await world.run([...COMMAND, '--apply']);
    const [pr] = readGitHub(world.fakes.dir).pullRequests;
    const calls = world.fakes.calls().length;

    const second = await world.run(['describe-prs', '--apply', '--night', CLI_NIGHT]);

    expect(first.text).toMatch(/1 of 1 pull request changed$/);
    expect(pr?.title).toBe('fix(App): add a private constructor [java:S1118]');
    expect(pr?.body).toContain('## Why it matters');
    expect(second).toEqual({
      exitCode: 0,
      text: `Night ${CLI_NIGHT}\n0 of 1 pull request changed`,
    });
    expect(writesSince(calls)).toEqual([]);
  });

  it('exits 1 for a night without pull requests', async () => {
    expect(await world.run(['describe-prs', '--night', '2020-01-01'])).toEqual({
      exitCode: 1,
      text: 'Night 2020-01-01: no pull request was recorded',
    });
  });
});
