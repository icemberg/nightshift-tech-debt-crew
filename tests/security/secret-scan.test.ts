import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { fileExists, readText } from '../support/harness-fs.ts';
import { nightFixes, nightTasks } from '../support/night-fixture.ts';

// CI scans every push with gitleaks. SonarQube's issue keys look random, so .gitleaks.toml lets their shape pass.

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const CONFIG_PATH = join(ROOT, '.gitleaks.toml');
const ISSUE_KEY = 'AaKPS-mogDY9Fuzk4zB5';

/** The settings without their comments. */
function config(): string {
  const text = fileExists(CONFIG_PATH) ? readText(CONFIG_PATH) : '';
  return text.replaceAll(/^[ \t]*#.*$/gm, '');
}

/** The one shape that may pass. Gitleaks tries it on the secret it found, not on the whole line. */
function allowed(): RegExp {
  const patterns = [...config().matchAll(/'''(.+?)'''/g)].map((match) => match[1] ?? '');
  expect(patterns).toHaveLength(1);
  // eslint-disable-next-line security/detect-non-literal-regexp -- the pattern of our own config
  return new RegExp(patterns[0] ?? '');
}

function keysInRunLog(): readonly string[] {
  const lines = readText(join(ROOT, 'runs', '2026-12-21', 'events.jsonl'))
    .trim()
    .split('\n');
  return lines
    .map((line) => (JSON.parse(line) as { taskKey?: string }).taskKey)
    .filter((key) => key !== undefined);
}

describe('.gitleaks.toml', () => {
  it('keeps every default rule', () => {
    expect(config()).toMatch(/^\[extend\]\s+useDefault = true$/m);
    expect(config()).not.toMatch(/disabledRules/);
  });

  it('lets nothing pass by its file, commit, line or a word in it, and only for one rule', () => {
    expect(config()).not.toMatch(/\b(?:paths|commits|stopwords|regexTarget)\b/);
    expect(config().match(/^\[.*\]$/gm)).toEqual(['[extend]', '[[rules]]', '[[rules.allowlists]]']);
    expect(config()).toMatch(/^id = "generic-api-key"$/m);
  });

  it.each([
    ['the run log', keysInRunLog],
    ['the ledger fixture', () => nightTasks().map(({ key }) => key)],
    ['the fixes fixture', () => [...nightFixes().keys()]],
  ])('lets every issue key in %s pass', (_where, keys) => {
    const shape = allowed();
    const found = new Set(keys());

    expect(found.size).toBeGreaterThanOrEqual(40);
    expect([...found].filter((key) => !shape.test(key))).toEqual([]);
  });

  // Built at runtime, so that gitleaks finds no token in this file.
  const BODY = 'Ab3xK9'.repeat(14);

  it.each([
    ['a GitHub token', `ghp_${BODY.slice(0, 36)}`],
    ['a fine-grained GitHub token', `github_pat_${BODY.slice(0, 82)}`],
    ['a model API key', `sk-${BODY.slice(0, 48)}`],
    ['a model API key as long as an issue key', `sk-${BODY.slice(0, 17)}`],
    // As https://aicredits.in/docs/authentication gives it: 64 hex characters after the prefix.
    ['a key of aicredits', `sk-live-${'c0ffee12'.repeat(8)}`],
    ['a project token of SonarQube', `sqp_${'c0ffee12'.repeat(5)}`],
    ['a user token of SonarQube', `squ_${'c0ffee12'.repeat(5)}`],
    ['40 hex characters', 'c0ffee12'.repeat(5)],
    ['40 hex characters that begin like an issue key', `Aa${'c0ffee12'.repeat(5).slice(2)}`],
    ['20 other random characters', BODY.slice(0, 20)],
    ['an issue key inside a longer secret', `${ISSUE_KEY}${BODY.slice(0, 20)}`],
    ['a longer secret that ends like an issue key', `${BODY.slice(0, 20)}${ISSUE_KEY}`],
    ['an issue key with another character in it', ISSUE_KEY.replace('-', '.')],
  ])('still reports %s', (_what, secret) => {
    expect(allowed().test(secret)).toBe(false);
  });
});
