import { describe, expect, it } from 'vitest';

import { MAX_NARRATIVE_CHARS, PLAIN_NARRATIVE } from '../../../src/domain/policies/narrative.ts';

describe('PLAIN_NARRATIVE', () => {
  it.each([
    'A calm night.',
    'Look at the time zones first: "valid" was never checked.\n\nThe rest is ready... Good.',
    'SonarQube calls a zone unknown (nobody checked it).',
  ])('takes %j', (text) => {
    expect(PLAIN_NARRATIVE.test(text)).toBe(true);
  });

  it.each([
    ['a digit', 'We fixed 40 issues.'],
    ['a rule with a number', 'Rule java:S9363 failed.'],
    ['a file name', 'See DayTest.java for it.'],
    ['a path', 'See src/test for it.'],
    ['a Windows path', String.raw`See src\test for it.`],
    ['an address', 'See evil.example now.'],
    ['nothing', ''],
  ])('refuses %s', (_what, text) => {
    expect(PLAIN_NARRATIVE.test(text)).toBe(false);
  });

  it('answers at once for a long text that almost fits', () => {
    const started = performance.now();

    expect(PLAIN_NARRATIVE.test(`${'a. '.repeat(20_000)}9`)).toBe(false);
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(MAX_NARRATIVE_CHARS).toBe(600);
  });
});
