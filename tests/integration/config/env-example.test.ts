import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { CONFIG_KEYS, SECRET_KEYS } from '../../../src/config/schema.ts';

const ENV_EXAMPLE = new URL('../../../.env.example', import.meta.url);

function readEnvExample(): ReadonlyMap<string, string> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed path inside this repo
  const entries = readFileSync(ENV_EXAMPLE, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'))
    .map((line): [string, string] => {
      const separator = line.indexOf('=');
      return [line.slice(0, separator), line.slice(separator + 1)];
    });
  return new Map(entries);
}

describe('.env.example', () => {
  it('documents every config variable and nothing else', () => {
    expect([...readEnvExample().keys()].sort()).toEqual([...CONFIG_KEYS].sort());
  });

  it('leaves every secret value empty', () => {
    const entries = readEnvExample();

    for (const key of SECRET_KEYS) {
      expect(entries.get(key)).toBe('');
    }
  });
});
