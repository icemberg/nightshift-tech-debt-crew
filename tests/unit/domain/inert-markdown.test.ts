import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { codeSpan, inertMarkdown } from '../../../src/domain/policies/inert-markdown.ts';

const CODE_SPAN = /`[^`]*`/g;

describe('inertMarkdown', () => {
  it.each([
    ['plain text stays as it is.', 'plain text stays as it is.'],
    ['ask @admin now', 'ask `@admin` now'],
    ['mail me@evil.example', 'mail `me@evil.example`'],
    ['see https://evil.example/x', 'see `https://evil.example/x`'],
    ['see www.evil.example', 'see `www.evil.example`'],
    ['[click](https://evil.example)', '`[click](https://evil.example)`'],
    ['![x](a.png)', '!\\[x\\](a.png)'],
    ['<img src=x> hi', '`<img` `src=x>` hi'],
    ['closes #12 and GH-3', 'closes `#12` and `GH-3`'],
    ['&#64;admin', '`&#64;admin`'],
    ['a `b` c', "a 'b' c"],
    ['*bold* _it_ ~~no~~ $x$', '\\*bold\\* \\_it\\_ \\~\\~no\\~\\~ \\$x\\$'],
    ['# Title', '\\# Title'],
    ['- item', '\\- item'],
    ['1. item', '1\\. item'],
    ['one\n\n## two\u0000\u202e three', 'one ## two three'],
  ])('makes %j inert', (text, inert) => {
    expect(inertMarkdown(text, 200)).toBe(inert);
  });

  it('cuts a long text with a visible marker', () => {
    const text = inertMarkdown('word '.repeat(1_000), 400);

    expect(text.length).toBeLessThanOrEqual(400 + ' [truncated]'.length);
    expect(text).toMatch(/ \[truncated\]$/);
  });

  it('leaves no mention, link, tag or reference outside a code span, whatever the text', async () => {
    const risky = fc.constantFrom(
      '@',
      '<',
      '>',
      '://',
      'www.',
      '`',
      '#1',
      ' ',
      '\n',
      '[',
      '](',
      '\\',
      '&',
    );
    const text = fc.array(fc.oneof(risky, fc.string({ maxLength: 6 })), { maxLength: 30 });

    await fc.assert(
      fc.property(text, (parts) => {
        const outside = inertMarkdown(parts.join(''), 300).replaceAll(CODE_SPAN, '');
        expect(outside).not.toMatch(/[@<>`\n]|:\/\/|www\.|#\d/i);
        expect(outside).not.toMatch(/(?<!\\)(?:\\\\)*\[(?!truncated\]$)/);
      }),
    );
  });
});

describe('codeSpan', () => {
  it.each([
    ['src/A.java', '`src/A.java`'],
    ['a`b\n@c', "`a'b @c`"],
    ['', '` `'],
  ])('quotes %j', (text, span) => {
    expect(codeSpan(text)).toBe(span);
  });
});
