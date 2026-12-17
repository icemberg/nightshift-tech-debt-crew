import { describe, expect, it } from 'vitest';

import { FixGamingError } from '../../src/domain/errors.ts';
import type { ChangedFile } from '../../src/domain/policies/fix-limits.ts';
import { NoGamingPolicy, type NoGamingRule } from '../../src/domain/policies/no-gaming-policy.ts';
import { changedFile } from '../support/diff.ts';

const policy = new NoGamingPolicy();
const TEST_FILE = 'src/test/java/AppTest.java';

function rulesFor(...files: ChangedFile[]): readonly NoGamingRule[] {
  return policy.check({ files }).map((violation) => violation.rule);
}

function adding(line: string): ChangedFile {
  return changedFile(TEST_FILE, { addedLines: [line] });
}

function removing(line: string): ChangedFile {
  return changedFile(TEST_FILE, { removedLines: [line] });
}

describe('NoGamingPolicy refuses added suppressions', () => {
  it.each([
    ['NOSONAR in a // comment', 'int count = 0; // NOSONAR'],
    ['NOSONAR in a /* */ comment', 'int count = 0; /* NOSONAR */'],
    ['NOSONAR at the end of a line', 'callLegacyApi(); //NOSONAR java:S1118'],
    ['NOSONAR in mixed case', 'int count = 0; // NoSonar'],
    ['@SuppressWarnings', '@SuppressWarnings("all")'],
    ['@java.lang.SuppressWarnings', '@java.lang.SuppressWarnings("unchecked")'],
    ['@SuppressFBWarnings', '@SuppressFBWarnings("NP_NULL_ON_SOME_PATH")'],
    ['a marker that is only inside a string literal', 'String note = "see NOSONAR";'],
    ['a marker in an unrelated comment', '// this class never needs @SuppressWarnings'],
  ])('refuses %s', (_case, line) => {
    expect(rulesFor(adding(line))).toEqual(['SUPPRESSION_ADDED']);
  });
});

describe('NoGamingPolicy refuses disabled tests', () => {
  it.each([
    '@Disabled',
    '@Disabled("flaky")',
    '@DisabledOnOs(OS.WINDOWS)',
    '@Ignore',
    '@org.junit.Ignore',
    'String reason = "@Ignore";',
  ])('refuses an added %j', (line) => {
    expect(rulesFor(adding(line))).toEqual(['TEST_DISABLED']);
  });
});

describe('NoGamingPolicy refuses removed tests', () => {
  it.each(['@Test', '@org.junit.jupiter.api.Test'])(
    'refuses a removed %j with nothing in its place',
    (line) => {
      expect(rulesFor(removing(line))).toEqual(['TEST_REMOVED']);
    },
  );
});

describe('NoGamingPolicy refuses removed assertions', () => {
  it.each([
    'assertEquals(1, total);',
    'assertThat(result).isEqualTo(2);',
    'assertThrows(IllegalStateException.class, () -> service.run());',
    'fail("should have thrown");',
    'verify(repository).save(order);',
  ])('refuses a removed %j with nothing in its place', (line) => {
    expect(rulesFor(removing(line))).toEqual(['ASSERTION_REMOVED']);
  });
});

describe('NoGamingPolicy refuses symlinks and submodules', () => {
  it('refuses a symlink', () => {
    expect(rulesFor(changedFile('lib/shared', { kind: 'symlink' }))).toEqual(['SYMLINK']);
  });

  it('refuses a submodule change', () => {
    expect(rulesFor(changedFile('vendor/lib', { kind: 'submodule' }))).toEqual(['SUBMODULE']);
  });
});

describe('NoGamingPolicy.assertWithin', () => {
  it('reports every violation together', () => {
    const files = [
      changedFile('lib/shared', { kind: 'symlink' }),
      changedFile(TEST_FILE, {
        addedLines: ['int count = 0; // NOSONAR', '@Disabled'],
        removedLines: ['@Test', 'assertEquals(1, count);'],
      }),
    ];

    let caught: unknown;
    try {
      policy.assertWithin({ files });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(FixGamingError);
    expect((caught as FixGamingError).violations.map((v) => v.rule)).toEqual([
      'SYMLINK',
      'SUPPRESSION_ADDED',
      'TEST_DISABLED',
      'TEST_REMOVED',
      'ASSERTION_REMOVED',
    ]);
  });
});
