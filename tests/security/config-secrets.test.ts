import { describe, expect, it } from 'vitest';

import type { InvalidConfigError } from '../../src/config/schema.ts';
import { CANARY_PATTERN, CanarySecrets, canaryMarker } from '../support/canary-secrets.ts';
import { configErrorFor, validConfigEnv } from '../support/config-env.ts';

function everythingTheErrorShows(error: InvalidConfigError): string {
  const parts = [error.message, String(error), error.stack ?? '', JSON.stringify(error.context)];
  return parts.join('\n');
}

describe('config errors', () => {
  it('never show secret values when another variable is invalid', () => {
    const secrets = CanarySecrets.create();
    const error = configErrorFor(validConfigEnv({ ...secrets.env(), MAX_TASKS_PER_NIGHT: '0' }));

    expect(secrets.leaksIn(everythingTheErrorShows(error))).toEqual([]);
  });

  it('never show the values they reject', () => {
    const error = configErrorFor(
      validConfigEnv({
        DISCORD_WEBHOOK_URL: `http://${canaryMarker('webhook')}.example/hook`,
        MAX_TASKS_PER_NIGHT: canaryMarker('limit'),
        TARGET_REPO_SLUG: canaryMarker('slug'),
        TARGET_REPO_PATH: canaryMarker('path'),
        SCOUT_MODEL: canaryMarker('model'),
        AUTO_MERGE: canaryMarker('flag'),
        MAX_SEVERITY: canaryMarker('severity'),
        MODEL_PRICES: `openai:${canaryMarker('price')}=cheap`,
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
        'MODEL_PRICES',
      ],
    });
    expect(everythingTheErrorShows(error)).not.toMatch(CANARY_PATTERN);
  });
});
