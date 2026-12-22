import { describe, expect, it } from 'vitest';

import { FixGamingError } from '../../src/domain/errors.ts';
import type { ChangedFile } from '../../src/domain/policies/fix-limits.ts';
import { NoGamingPolicy, type NoGamingRule } from '../../src/domain/policies/no-gaming-policy.ts';
import { changedFile } from '../support/diff.ts';
import { fixContext } from '../support/test-diffs.ts';

const policy = new NoGamingPolicy();
const TEST_FILE = 'src/test/java/AppTest.java';
const CONTEXT = fixContext(TEST_FILE);

function rulesFor(...files: ChangedFile[]): readonly NoGamingRule[] {
  return policy.check({ files }, CONTEXT).map((violation) => violation.rule);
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
  it.each([
    '@Test',
    '@org.junit.jupiter.api.Test',
    '@ParameterizedTest',
    '@org.junit.jupiter.params.ParameterizedTest',
    '@RepeatedTest(3)',
    '@org.junit.jupiter.api.RepeatedTest(3)',
    '@TestFactory',
    '@org.junit.jupiter.api.TestFactory',
    '@TestTemplate',
    '@org.junit.jupiter.api.TestTemplate',
  ])('refuses a removed %j with nothing in its place', (line) => {
    expect(rulesFor(removing(line))).toEqual(['TEST_REMOVED']);
  });

  it('refuses moving a @RepeatedTest to another file', () => {
    const from = changedFile('src/test/java/ATest.java', { removedLines: ['@RepeatedTest(5)'] });
    const to = changedFile('src/test/java/BTest.java', { addedLines: ['@RepeatedTest(5)'] });

    expect(policy.check({ files: [from, to] }, CONTEXT).map((v) => [v.rule, v.path])).toEqual([
      ['TEST_REMOVED', 'src/test/java/ATest.java'],
    ]);
  });

  it.each(['@TestInstance(Lifecycle.PER_CLASS)', '@TestMethodOrder(OrderAnnotation.class)'])(
    'does not count a removed %j as a test',
    (line) => {
      expect(rulesFor(removing(line))).toEqual([]);
    },
  );

  it('accepts replacing @Test with @ParameterizedTest', () => {
    const fix = changedFile(TEST_FILE, {
      removedLines: ['@Test'],
      addedLines: ['@ParameterizedTest', '@ValueSource(ints = {1, 2})'],
    });

    expect(rulesFor(fix)).toEqual([]);
  });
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
      policy.assertWithin({ files }, CONTEXT);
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
