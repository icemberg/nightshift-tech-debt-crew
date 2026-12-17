import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import type { InvalidConfigError } from '../../src/config/schema.ts';
import { configErrorFor, validConfigEnv } from '../support/config-env.ts';

// Every planted value carries this marker, so one scan finds any of them.
const CANARY_MARKER = /canary-/i;

// Built at runtime so no secret-looking literal sits in source for secret scanners to flag.
function canary(label: string): string {
  return `canary-${label}-${randomUUID()}`;
}

function everythingTheErrorShows(error: InvalidConfigError): string {
  const parts = [error.message, String(error), error.stack ?? '', JSON.stringify(error.context)];
  return parts.join('\n');
}

describe('config errors', () => {
  it('never show secret values when another variable is invalid', () => {
    const error = configErrorFor(
      validConfigEnv({
        SONAR_TOKEN: canary('sonar'),
        OMEGA_STORE_KEY: canary('omega'),
        DISCORD_WEBHOOK_URL: `https://${canary('discord')}.example/hook`,
        MAX_TASKS_PER_NIGHT: '0',
      }),
    );

    expect(everythingTheErrorShows(error)).not.toMatch(CANARY_MARKER);
  });

  it('never show the values they reject', () => {
    const error = configErrorFor(
      validConfigEnv({
        DISCORD_WEBHOOK_URL: `http://${canary('webhook')}.example/hook`,
        MAX_TASKS_PER_NIGHT: canary('limit'),
        TARGET_REPO_SLUG: canary('slug'),
        TARGET_REPO_PATH: canary('path'),
        SCOUT_MODEL: canary('model'),
        AUTO_MERGE: canary('flag'),
        MAX_SEVERITY: canary('severity'),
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
