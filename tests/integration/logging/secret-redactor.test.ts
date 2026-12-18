import { describe, expect, it } from 'vitest';

import { SecretRedactor } from '../../../src/infrastructure/logging/secret-redactor.ts';

// Built at runtime, so secret scanners see no token in this file.
const BODY = 'Ab3'.repeat(14);
const SECRET = 'p/w+d "quoted" \\ caf\u00E9';

describe('SecretRedactor', () => {
  const redactor = new SecretRedactor([SECRET]);
  const base64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');

  it.each([
    ['as it is', SECRET],
    ['URL-encoded', encodeURIComponent(SECRET)],
    [
      'URL-encoded in lower case',
      encodeURIComponent(SECRET).replace(/%../g, (c) => c.toLowerCase()),
    ],
    ['JSON-escaped', JSON.stringify(SECRET).slice(1, -1)],
    [
      'JSON-escaped with escaped slashes',
      JSON.stringify(SECRET).slice(1, -1).replaceAll('/', '\\/'),
    ],
  ])('replaces a known secret %s, every time it appears', (_label, form) => {
    expect(redactor.redact(`a ${form} b ${form} c`)).toBe('a [redacted] b [redacted] c');
  });

  it.each(['', 'u', 'us'])('replaces it inside base64 after %j', (prefix) => {
    const redacted = redactor.redact(base64(`${prefix}${SECRET}:`));

    expect(redacted).toContain('[redacted]');
    expect(Buffer.from(redacted, 'base64').toString('utf8')).not.toContain('quoted');
  });

  it('replaces the host and the long path pieces of a secret URL', () => {
    const webhook = new SecretRedactor([`https://hooks.example.test/api/${BODY}?x=1`]);

    expect(webhook.redact(`ENOTFOUND hooks.example.test, path /api/${BODY}`)).toBe(
      'ENOTFOUND [redacted], path /api/[redacted]',
    );
  });

  it.each([
    ['a GitHub token', `ghp_${BODY}`],
    ['a fine-grained GitHub token', `github_pat_${BODY}`],
    ['a SonarQube token', `squ_${BODY}`],
    ['a model API key', `sk-${BODY}`],
    ['a bearer header', `Bearer ${BODY}`],
    ['a Discord webhook', `https://discord.com/api/webhooks/123456/${BODY}`],
  ])('replaces %s it was never given', (_label, token) => {
    expect(new SecretRedactor([]).redact(`before ${token} after`)).toBe('before [redacted] after');
  });

  it('leaves ordinary text, commit ids and issue keys alone', () => {
    const text = `Fixed java:S1118 in src/App.java at ${'c0ffee'.padEnd(40, '0')} (AX-1)`;

    expect(redactor.redact(text)).toBe(text);
  });

  it('ignores an empty secret', () => {
    expect(new SecretRedactor(['']).redact('abc')).toBe('abc');
  });
});
