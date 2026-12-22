import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { CONFIG_KEYS, SECRET_KEYS, loadConfig } from '../../../src/config/schema.ts';
import { configErrorFor, validConfigEnv } from '../../support/config-env.ts';

const REQUIRED_KEYS = [
  'TARGET_REPO_PATH',
  'TARGET_REPO_SLUG',
  'SONAR_TOKEN',
  'SONAR_ORGANIZATION',
  'SONAR_PROJECT_KEY',
  'ALLOWED_RULES',
  'SCOUT_MODEL',
  'FIXER_MODEL',
  'VERIFIER_MODEL',
  'REPORTER_MODEL',
  'MODEL_PRICES',
];

describe('loadConfig', () => {
  it('fills in the default for every optional variable', () => {
    const config = loadConfig(validConfigEnv());

    expect(config).toMatchObject({
      TARGET_DEFAULT_BRANCH: 'main',
      RUNS_DIR: resolve('runs'),
      STATE_DIR: resolve('.nightshift'),
      ALLOWED_TYPES: ['CODE_SMELL', 'BUG'],
      MAX_SEVERITY: 'MINOR',
      MAX_EFFORT_MINUTES: 30,
      MAX_FILES_PER_FIX: 3,
      MAX_LINES_PER_FIX: 50,
      EXCLUDED_PATHS: [],
      MAX_TASKS_PER_NIGHT: 10,
      MAX_TASKS_PER_SCOUT: 3,
      MAX_ATTEMPTS_PER_TASK: 2,
      TIRION_TIMEOUT_SECONDS: 900,
      TIRION_MAX_MODEL_REQUESTS: 50,
      TIRION_MAX_USD_PER_REQUEST: 0.005,
      MAX_RUN_USD: 2,
      GATE_TIMEOUT_MINUTES: 10,
      MAX_CONSECUTIVE_FAILURES: 3,
      MAX_UNTRUSTED_TEXT_CHARS: 4000,
      SHIFT_END_TIME: '06:00',
      SCOUT_INTERVAL_MINUTES: 30,
      AUTO_MERGE: false,
    });
    expect(config.DISCORD_WEBHOOK_URL).toBeUndefined();
    expect(config.MAVEN_REPO_LOCAL).toBeUndefined();
  });

  it('takes runtime folders anywhere outside the target, next to it included', () => {
    const folders = {
      MAVEN_REPO_LOCAL: resolve('m2'),
      RUNS_DIR: resolve('target-repo-runs'),
      STATE_DIR: resolve('..', 'state'),
    };

    expect(loadConfig(validConfigEnv(folders))).toMatchObject(folders);
  });

  it('reads the values that are set', () => {
    const config = loadConfig(
      validConfigEnv({
        MAX_TASKS_PER_NIGHT: '5',
        MAX_TASKS_PER_SCOUT: '2',
        MAX_RUN_USD: '1.5',
        MAX_SEVERITY: 'MAJOR',
        AUTO_MERGE: 'true',
        SHIFT_END_TIME: '23:59',
        DISCORD_WEBHOOK_URL: 'https://discord.example/hook',
      }),
    );

    expect(config).toMatchObject({
      MAX_TASKS_PER_NIGHT: 5,
      MAX_TASKS_PER_SCOUT: 2,
      MAX_RUN_USD: 1.5,
      MAX_SEVERITY: 'MAJOR',
      AUTO_MERGE: true,
      SHIFT_END_TIME: '23:59',
      DISCORD_WEBHOOK_URL: 'https://discord.example/hook',
    });
  });

  it.each([
    ['neither', {}],
    ['a model alone', { FIXER_TIRION_MODEL: 'claude-haiku-5-5' }],
    ['both', { FIXER_TIRION_PROFILE: 'claude_code', FIXER_TIRION_MODEL: 'vendor/model:1.5' }],
  ])('takes %s of the Tirion settings', (_what, env) => {
    const { FIXER_TIRION_PROFILE, FIXER_TIRION_MODEL } = loadConfig(validConfigEnv(env));

    expect({ FIXER_TIRION_PROFILE, FIXER_TIRION_MODEL }).toEqual({
      FIXER_TIRION_PROFILE: undefined,
      FIXER_TIRION_MODEL: undefined,
      ...env,
    });
  });

  it('reads AUTO_MERGE=false as false', () => {
    expect(loadConfig(validConfigEnv({ AUTO_MERGE: 'false' })).AUTO_MERGE).toBe(false);
  });

  it('trims comma-separated lists and drops empty entries', () => {
    const config = loadConfig(
      validConfigEnv({
        ALLOWED_RULES: ' java:S1118 , ,java:S1481 ',
        EXCLUDED_PATHS: 'gen/, ,lib/',
      }),
    );

    expect(config.ALLOWED_RULES).toEqual(['java:S1118', 'java:S1481']);
    expect(config.EXCLUDED_PATHS).toEqual(['gen/', 'lib/']);
  });

  it.each([
    ['BUG', ['BUG']],
    [' BUG , ,CODE_SMELL ', ['BUG', 'CODE_SMELL']],
  ])('reads ALLOWED_TYPES=%j', (value, expected) => {
    expect(loadConfig(validConfigEnv({ ALLOWED_TYPES: value })).ALLOWED_TYPES).toEqual(expected);
  });

  it('treats empty and blank values as unset', () => {
    const config = loadConfig(
      validConfigEnv({
        MAX_TASKS_PER_NIGHT: '   ',
        DISCORD_WEBHOOK_URL: '',
        TARGET_DEFAULT_BRANCH: undefined,
      }),
    );

    expect(config.MAX_TASKS_PER_NIGHT).toBe(10);
    expect(config.DISCORD_WEBHOOK_URL).toBeUndefined();
    expect(config.TARGET_DEFAULT_BRANCH).toBe('main');
  });

  it('ignores variables it does not know', () => {
    // OMEGA_STORE_KEY was a setting once, so an old .env may still hold it.
    const config = loadConfig(validConfigEnv({ PATH: '/usr/bin', OMEGA_STORE_KEY: 'old' }));

    expect(config).not.toHaveProperty('PATH');
    expect(config).not.toHaveProperty('OMEGA_STORE_KEY');
  });

  it('returns a frozen config, lists included', () => {
    const config = loadConfig(validConfigEnv());

    expect(Object.isFrozen(config)).toBe(true);
    expect(Object.isFrozen(config.ALLOWED_RULES)).toBe(true);
    expect(Object.isFrozen(config.ALLOWED_TYPES)).toBe(true);
    expect(Object.isFrozen(config.EXCLUDED_PATHS)).toBe(true);
  });
});

describe('loadConfig with invalid settings', () => {
  it('lists every missing required variable in one error', () => {
    const error = configErrorFor({});

    for (const key of REQUIRED_KEYS) {
      expect(error.message).toContain(`${key}: is required`);
    }
    expect(error.context).toEqual({ variables: REQUIRED_KEYS });
  });

  it('uses the stable CONFIG_INVALID code', () => {
    expect(configErrorFor({}).code).toBe('CONFIG_INVALID');
  });

  it('names only the invalid variables in its context', () => {
    const error = configErrorFor(validConfigEnv({ MAX_TASKS_PER_NIGHT: '0', AUTO_MERGE: 'yes' }));

    expect(error.context).toEqual({ variables: ['MAX_TASKS_PER_NIGHT', 'AUTO_MERGE'] });
  });

  describe.each(['MAX_TASKS_PER_NIGHT', 'MAX_TASKS_PER_SCOUT'])('%s', (name) => {
    it.each(['0', '-1', '2.5', 'ten'])('rejects %j as a limit', (value) => {
      const error = configErrorFor(validConfigEnv({ [name]: value }));

      expect(error.message).toContain(`${name}:`);
    });
  });

  it.each(['99', '0', 'many'])('rejects %j as the untrusted text budget', (value) => {
    const error = configErrorFor(validConfigEnv({ MAX_UNTRUSTED_TEXT_CHARS: value }));

    expect(error.message).toContain('MAX_UNTRUSTED_TEXT_CHARS:');
  });

  it('accepts 100 as the smallest untrusted text budget', () => {
    const config = loadConfig(validConfigEnv({ MAX_UNTRUSTED_TEXT_CHARS: '100' }));

    expect(config.MAX_UNTRUSTED_TEXT_CHARS).toBe(100);
  });

  it.each(['0', 'cheap', '1.2.3', '.5', '1.', '1e3', '0x10', '-1.5'])(
    'rejects %j as the spend cap',
    (value) => {
      const error = configErrorFor(validConfigEnv({ MAX_RUN_USD: value }));

      expect(error.message).toContain('MAX_RUN_USD:');
    },
  );

  it.each(['0', '-1', 'free'])('rejects %j as the price of a request', (value) => {
    const error = configErrorFor(validConfigEnv({ TIRION_MAX_USD_PER_REQUEST: value }));

    expect(error.context).toEqual({ variables: ['TIRION_MAX_USD_PER_REQUEST'] });
  });

  it('rejects an AUTO_MERGE value other than true or false', () => {
    expect(configErrorFor(validConfigEnv({ AUTO_MERGE: 'yes' })).message).toContain(
      'AUTO_MERGE: must be true or false',
    );
  });

  it('rejects an allow-list with no rules', () => {
    expect(configErrorFor(validConfigEnv({ ALLOWED_RULES: ' , ' })).message).toContain(
      'ALLOWED_RULES: must list at least one rule',
    );
  });

  it.each([' , ', 'SMELL', 'bug', 'SMELL,BUG,ODOUR'])(
    'rejects %j as the issue types, in one message without the value',
    (value) => {
      const error = configErrorFor(validConfigEnv({ ALLOWED_TYPES: value }));

      expect(error.message).toBe(
        'Invalid configuration:\n  ALLOWED_TYPES: must list one or more of CODE_SMELL, BUG',
      );
      expect(error.context).toEqual({ variables: ['ALLOWED_TYPES'] });
    },
  );

  it('rejects an unknown severity', () => {
    expect(configErrorFor(validConfigEnv({ MAX_SEVERITY: 'HUGE' })).message).toContain(
      'MAX_SEVERITY: must be one of',
    );
  });

  it('rejects a model id without a vendor', () => {
    expect(configErrorFor(validConfigEnv({ FIXER_MODEL: 'gpt-4.1' })).message).toContain(
      'FIXER_MODEL: must be vendor:model',
    );
  });

  it('runs the tests of the target in Docker unless told otherwise', () => {
    const settings = { TEST_SANDBOX: undefined, MAVEN_REPO_LOCAL: resolve('m2') };

    expect(loadConfig(validConfigEnv(settings)).TEST_SANDBOX).toBe('docker');
    expect(loadConfig(validConfigEnv({ TEST_SANDBOX: 'local' })).TEST_SANDBOX).toBe('local');
  });

  it('needs MAVEN_REPO_LOCAL for the Docker sandbox', () => {
    const error = configErrorFor(validConfigEnv({ TEST_SANDBOX: 'docker' }));

    expect(error.message).toContain('MAVEN_REPO_LOCAL: is required, unless TEST_SANDBOX is local');
    expect(error.context).toEqual({ variables: ['MAVEN_REPO_LOCAL'] });
  });

  it.each(['Docker', 'none', 'false'])('rejects %j as the test sandbox', (value) => {
    expect(configErrorFor(validConfigEnv({ TEST_SANDBOX: value })).message).toContain(
      'TEST_SANDBOX: must be docker or local',
    );
  });

  it('refuses a Tirion provider profile without a model', () => {
    const error = configErrorFor(validConfigEnv({ FIXER_TIRION_PROFILE: 'claude_code' }));

    expect(error.message).toContain(
      'FIXER_TIRION_MODEL: is required when FIXER_TIRION_PROFILE is set',
    );
    expect(error.context).toEqual({ variables: ['FIXER_TIRION_MODEL'] });
  });

  it.each(['--access', '-x', 'two words', 'a;b', '%PATH%'])(
    'rejects %j as a name for Tirion',
    (value) => {
      const env = { FIXER_TIRION_PROFILE: value, FIXER_TIRION_MODEL: value };

      expect(configErrorFor(validConfigEnv(env)).context).toEqual({
        variables: ['FIXER_TIRION_PROFILE', 'FIXER_TIRION_MODEL'],
      });
    },
  );

  it.each(['http://discord.example/hook', 'not a url'])('rejects %j as the webhook', (value) => {
    expect(configErrorFor(validConfigEnv({ DISCORD_WEBHOOK_URL: value })).message).toContain(
      'DISCORD_WEBHOOK_URL: must be an https URL',
    );
  });

  it.each(['TARGET_REPO_PATH', 'MAVEN_REPO_LOCAL', 'RUNS_DIR', 'STATE_DIR'])(
    'rejects a relative path as %s',
    (key) => {
      expect(configErrorFor(validConfigEnv({ [key]: 'some/folder' })).message).toContain(
        `${key}: must be an absolute path`,
      );
    },
  );

  describe.each(['MAVEN_REPO_LOCAL', 'RUNS_DIR', 'STATE_DIR'])('%s in the target', (key) => {
    const target = resolve('target-repo');

    it.each([
      ['the target itself', target],
      ['a folder in it', join(target, 'target', 'runs')],
      ['a folder whose name starts with two dots', join(target, '..runs')],
    ])('is refused: %s', (_what, folder) => {
      const error = configErrorFor(validConfigEnv({ [key]: folder }));

      expect(error.message).toContain(`${key}: must be outside TARGET_REPO_PATH`);
      expect(error.context).toEqual({ variables: [key] });
    });
  });

  it('refuses the default folders when the target is this project', () => {
    const error = configErrorFor(validConfigEnv({ TARGET_REPO_PATH: resolve('.') }));

    expect(error.context).toEqual({ variables: ['RUNS_DIR', 'STATE_DIR'] });
  });

  it('rejects a repo slug without an owner', () => {
    expect(configErrorFor(validConfigEnv({ TARGET_REPO_SLUG: 'sample-java' })).message).toContain(
      'TARGET_REPO_SLUG: must be owner/repo',
    );
  });

  it.each(['25:00', '6:00', '06:60'])('rejects %j as the shift end time', (value) => {
    expect(configErrorFor(validConfigEnv({ SHIFT_END_TIME: value })).message).toContain(
      'SHIFT_END_TIME: must be HH:MM (24-hour)',
    );
  });
});

describe('SECRET_KEYS', () => {
  it('lists only known config variables', () => {
    expect(CONFIG_KEYS).toEqual(expect.arrayContaining([...SECRET_KEYS]));
  });
});
