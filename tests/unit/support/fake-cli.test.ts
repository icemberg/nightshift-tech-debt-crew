import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  scenarioSchema,
  selectRule,
  workingRoot,
  type FakeCliScenario,
} from '../../support/bin/fake-cli.ts';

const SCENARIO: FakeCliScenario = {
  rules: [
    { args: ['pr', 'create'], times: 1, exitCode: 0, stdout: 'created' },
    { args: ['pr', 'create'], exitCode: 1, stderr: 'a pull request already exists' },
    { args: ['pr'], exitCode: 0 },
    { args: [], exitCode: 9 },
  ],
};

describe('selectRule', () => {
  it('picks the first rule whose args are a prefix of the call', () => {
    expect(selectRule(SCENARIO, ['pr', 'create', '--fill'], [])?.index).toBe(0);
  });

  it('skips a rule whose times are used up', () => {
    expect(selectRule(SCENARIO, ['pr', 'create'], [1])?.index).toBe(1);
  });

  it('keeps rule order, so an earlier general rule wins over a later one', () => {
    expect(selectRule(SCENARIO, ['pr', 'list'], [])?.index).toBe(2);
  });

  it('treats a rule with no args as matching any call', () => {
    expect(selectRule(SCENARIO, ['auth', 'status'], [])?.index).toBe(3);
  });

  it('returns undefined when no rule matches', () => {
    const scenario: FakeCliScenario = { rules: SCENARIO.rules.slice(0, 3) };

    expect(selectRule(scenario, ['auth', 'status'], [])).toBeUndefined();
  });

  it('does not match a call shorter than the rule', () => {
    const scenario: FakeCliScenario = { rules: SCENARIO.rules.slice(0, 1) };

    expect(selectRule(scenario, ['pr'], [])).toBeUndefined();
  });

  it('returns undefined when every matching rule is used up', () => {
    const scenario: FakeCliScenario = { rules: SCENARIO.rules.slice(0, 1) };

    expect(selectRule(scenario, ['pr', 'create'], [1])).toBeUndefined();
  });
});

describe('workingRoot', () => {
  const cwd = resolve('/work');

  it('uses the --cd folder for tirion', () => {
    expect(workingRoot('tirion', ['--cd', 'target', '--mode', 'build'], cwd)).toBe(
      resolve(cwd, 'target'),
    );
  });

  it('uses the working folder for tirion without --cd', () => {
    expect(workingRoot('tirion', ['--mode', 'build'], cwd)).toBe(cwd);
  });

  it('ignores --cd for other tools', () => {
    expect(workingRoot('gh', ['--cd', 'target'], cwd)).toBe(cwd);
  });
});

describe('scenarioSchema', () => {
  it.each([
    ['an unknown field', { rules: [{ args: [], exitCode: 0, shell: 'rm -rf /' }] }],
    ['an exit code above 255', { rules: [{ args: [], exitCode: 256 }] }],
    ['zero times', { rules: [{ args: [], exitCode: 0, times: 0 }] }],
  ])('rejects %s', (_case, scenario) => {
    expect(scenarioSchema.safeParse(scenario).success).toBe(false);
  });
});
