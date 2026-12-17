import { describe, expect, it } from 'vitest';

import type { InvalidConfigError } from '../../src/config/schema.ts';
import { configErrorFor, validConfigEnv } from '../support/config-env.ts';

// Every planted value carries this marker, so one scan finds any of them.
const CANARY_MARKER = /canary-/i;

function everythingTheErrorShows(error: InvalidConfigError): string {
  const parts = [error.message, String(error), error.stack ?? '', JSON.stringify(error.context)];
  return parts.join('\n');
}

describe('config errors', () => {
  it('never show secret values when another variable is invalid', () => {
    const error = configErrorFor(
      validConfigEnv({
        SONAR_TOKEN: 'canary-sonar-7f3c9a1e',
        OMEGA_STORE_KEY: 'canary-omega-2b8e1d4f',
        DISCORD_WEBHOOK_URL: 'https://canary-discord-5d1a.example/hook',
        MAX_TASKS_PER_NIGHT: '0',
      }),
    );

    expect(everythingTheErrorShows(error)).not.toMatch(CANARY_MARKER);
  });

  it('never show the values they reject', () => {
    const error = configErrorFor(
      validConfigEnv({
        DISCORD_WEBHOOK_URL: 'http://canary-webhook-9c2e.example/hook',
        MAX_TASKS_PER_NIGHT: 'canary-limit-4e7b',
        TARGET_REPO_SLUG: 'canary-slug-3c7b',
        TARGET_REPO_PATH: 'canary-path-1b9d',
        SCOUT_MODEL: 'canary-model-8a1f',
        AUTO_MERGE: 'canary-flag-6d2c',
        MAX_SEVERITY: 'canary-severity-0e5a',
      }),
    );

    expect(error.context).toEqual({
      variables: [
        'TARGET_REPO_PATH',
        'TARGET_REPO_SLUG',
        'MAX_SEVERITY',
        'MAX_TASKS_PER_NIGHT',
        'AUTO_MERGE',
        'DISCORD_WEBHOOK_URL',
        'SCOUT_MODEL',
      ],
    });
    expect(everythingTheErrorShows(error)).not.toMatch(CANARY_MARKER);
  });
});
