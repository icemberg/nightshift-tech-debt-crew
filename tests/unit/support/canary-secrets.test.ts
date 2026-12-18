import { describe, expect, it } from 'vitest';

import { CANARY_PATTERN, CanarySecrets, type Canary } from '../../support/canary-secrets.ts';

const secrets = CanarySecrets.create();

function canaryFor(variable: string): Canary {
  const canary = secrets.canaries.find((candidate) => candidate.variable === variable);
  if (canary === undefined) {
    throw new Error(`no canary for ${variable}`);
  }
  return canary;
}

const token = canaryFor('SONAR_TOKEN');
const webhook = canaryFor('DISCORD_WEBHOOK_URL');

describe('CanarySecrets', () => {
  it('plants a canary for every secret variable', () => {
    expect(Object.keys(secrets.env()).sort()).toEqual([
      'DISCORD_WEBHOOK_URL',
      'GITHUB_TOKEN',
      'OMEGA_STORE_KEY',
      'OPENAI_API_KEY',
      'SONAR_TOKEN',
    ]);
    for (const value of Object.values(secrets.env())) {
      expect(value).toMatch(CANARY_PATTERN);
    }
  });

  it('makes new values every time', () => {
    expect(CanarySecrets.create().env().SONAR_TOKEN).not.toBe(token.value);
  });

  it.each([
    ['plain', `Authorization: Bearer ${token.value}`],
    ['url', `GET /send?hook=${encodeURIComponent(webhook.value)}`],
    ['json', JSON.stringify({ url: webhook.value }).replaceAll('/', '\\/')],
    ['partial', `connecting to ${new URL(webhook.value).host}`],
  ] as const)('finds a canary written %s', (encoding, text) => {
    expect(secrets.leaksIn(text)).toHaveLength(1);
    expect(secrets.leaksIn(text).at(0)?.encoding).toBe(encoding);
  });

  it.each([0, 1, 2])('finds a canary inside base64 text at byte offset %i', (offset) => {
    const text = Buffer.from(`${'x'.repeat(offset)}token=${token.value};`).toString('base64');

    expect(secrets.leaksIn(text)).toEqual([{ variable: 'SONAR_TOKEN', encoding: 'base64' }]);
  });

  it('finds a canary in URL-safe base64', () => {
    const text = Buffer.from(`token=${token.value}`).toString('base64url');

    expect(secrets.leaksIn(text)).toEqual([{ variable: 'SONAR_TOKEN', encoding: 'base64' }]);
  });

  it('reports nothing for clean text, even another run of canaries', () => {
    const other = CanarySecrets.create();

    expect(secrets.leaksIn(`all clear; ${JSON.stringify(other.env())}`)).toEqual([]);
  });
});
