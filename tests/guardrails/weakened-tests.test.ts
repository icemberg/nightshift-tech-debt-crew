import { describe, expect, it } from 'vitest';

import type { ChangedFile } from '../../src/domain/policies/fix-limits.ts';
import { NoGamingPolicy, type NoGamingRule } from '../../src/domain/policies/no-gaming-policy.ts';
import { testCountViolations } from '../../src/domain/policies/test-weakening.ts';
import { changedFile, editAt } from '../support/diff.ts';
import { fixContext, MINUTE_TEST, PR_8, PR_8_TEXT } from '../support/test-diffs.ts';

// A fix must make the code right, not the test agree with the code (ARCHITECTURE.md §5.3).

const policy = new NoGamingPolicy();
const TEST_FILE = 'src/test/java/AppTest.java';
const MAIN_FILE = 'src/main/java/App.java';

function rulesFor(
  files: readonly ChangedFile[],
  issuePath = TEST_FILE,
  texts: Readonly<Record<string, string>> = {},
): readonly NoGamingRule[] {
  return policy.check({ files }, fixContext(issuePath, texts)).map((violation) => violation.rule);
}

function adding(line: string, path = TEST_FILE): ChangedFile {
  return changedFile(path, { addedLines: [line] });
}

describe('NoGamingPolicy refuses a changed expected value', () => {
  it('refuses pull request #8, which made the expected value fit the new time zone', () => {
    expect(rulesFor([PR_8], MINUTE_TEST, { [MINUTE_TEST]: PR_8_TEXT })).toEqual([
      'ASSERTION_VALUE_CHANGED',
    ]);
  });

  it.each([
    ['a number', ['assertEquals(4, twice(2));'], ['assertEquals(5, twice(2));']],
    ['a string', ['assertEquals("a", name);'], ['assertEquals("b", name);']],
    ['a boolean', ['assertEquals(true, ok);'], ['assertEquals(false, ok);']],
    ['a value for a weaker check', ['assertEquals(5, total);'], ['assertNotNull(total);']],
  ])('refuses %s changed in an assertion', (_what, removed, added) => {
    expect(rulesFor([editAt(TEST_FILE, 10, removed, added)])).toEqual(['ASSERTION_VALUE_CHANGED']);
  });

  it('refuses a value changed in the call of a helper of the same file that asserts', () => {
    const text = [
      'class AppTest {',
      '  @Test void last() {',
      '    checkLast(987882359999L, m);',
      '  }',
      '  private void checkLast(long expected, Minute m) {',
      '    assertEquals(expected, m.getLastMillisecond());',
      '  }',
      '}',
    ].join('\n');
    const fix = editAt(
      TEST_FILE,
      3,
      ['    checkLast(987889559999L, m);'],
      ['    checkLast(987882359999L, m);'],
    );

    expect(rulesFor([fix], TEST_FILE, { [TEST_FILE]: text })).toEqual(['ASSERTION_VALUE_CHANGED']);
  });

  it('refuses a changed constant that an assertion uses', () => {
    const text =
      'class AppTest {\n  static final long EXPECTED = 2L;\n  @Test void t() {\n    assertEquals(EXPECTED, total());\n  }\n}';
    const fix = editAt(
      TEST_FILE,
      2,
      ['  static final long EXPECTED = 1L;'],
      ['  static final long EXPECTED = 2L;'],
    );

    expect(rulesFor([fix], TEST_FILE, { [TEST_FILE]: text })).toEqual(['ASSERTION_VALUE_CHANGED']);
  });

  it('accepts a changed constant that no assertion uses', () => {
    const text =
      'class AppTest {\n  static final int SIZE = 4;\n  @Test void t() {\n    assertTrue(ok());\n  }\n}';
    const fix = editAt(
      TEST_FILE,
      2,
      ['  static final int SIZE = 3;'],
      ['  static final int SIZE = 4;'],
    );

    expect(rulesFor([fix], TEST_FILE, { [TEST_FILE]: text })).toEqual([]);
  });

  it('accepts a changed input that is not part of an assertion', () => {
    const fix = editAt(
      TEST_FILE,
      7,
      ['    calendar.setTimeZone(TimeZone.getTimeZone("Europe/Frankfurt"));'],
      ['    calendar.setTimeZone(TimeZone.getTimeZone("Europe/Berlin"));'],
    );

    expect(rulesFor([fix])).toEqual([]);
  });

  it('accepts a new assertion', () => {
    expect(rulesFor([editAt(TEST_FILE, 12, [], ['assertEquals(3, size);'])])).toEqual([]);
  });

  it('accepts an assertion that keeps its values', () => {
    const fix = editAt(TEST_FILE, 9, ['assertTrue(a == 4);'], ['assertEquals(4, a);']);

    expect(rulesFor([fix])).toEqual([]);
  });

  it('pairs removed and added lines hunk by hunk', () => {
    const fix = changedFile(TEST_FILE, {
      removedLines: ['assertEquals(4, a);', 'int b = 1;'],
      addedLines: ['assertEquals(4, a); // same', 'assertEquals(5, c);', 'int b = 2;'],
      hunks: [
        { oldStart: 3, oldCount: 1, newStart: 3, newCount: 2 },
        { oldStart: 20, oldCount: 1, newStart: 21, newCount: 1 },
      ],
    });

    expect(rulesFor([fix])).toEqual([]);
  });
});

describe('NoGamingPolicy looks at the whole file, not only at one place in it', () => {
  const two = [
    { oldStart: 3, oldCount: 1, newStart: 2, newCount: 0 },
    { oldStart: 20, oldCount: 0, newStart: 20, newCount: 1 },
  ];
  const HELPER = [
    'class AppTest {',
    '  @Test void last() {',
    '  }',
    '  private void checkLast(Minute m) {',
    '    assertEquals(5, m.getLast());',
    '  }',
    '}',
  ].join('\n');

  it('refuses a removed assertion made up for by an empty one elsewhere', () => {
    const fix = changedFile(TEST_FILE, {
      removedLines: ['assertEquals(5, total);'],
      addedLines: ['assertNotNull(name);'],
      hunks: two,
    });

    expect(rulesFor([fix])).toEqual(['ASSERTION_VALUE_CHANGED']);
  });

  it('accepts an assertion that only moved', () => {
    const line = 'assertEquals(5, total);';
    const fix = changedFile(TEST_FILE, { removedLines: [line], addedLines: [line], hunks: two });

    expect(rulesFor([fix])).toEqual([]);
  });

  it('refuses a constant removed in one place and added with another value elsewhere', () => {
    const text = 'class AppTest {\n  @Test void t() {\n    assertEquals(MAX, total());\n  }\n}';
    const fix = changedFile(TEST_FILE, {
      removedLines: ['  static final int MAX = 1;'],
      addedLines: ['  static final int MAX = 2;'],
      hunks: two,
    });

    expect(rulesFor([fix], TEST_FILE, { [TEST_FILE]: text })).toEqual(['ASSERTION_VALUE_CHANGED']);
  });

  it('refuses a removed call of a helper that asserts', () => {
    const fix = editAt(TEST_FILE, 3, ['    checkLast(m);'], []);

    expect(rulesFor([fix], TEST_FILE, { [TEST_FILE]: HELPER })).toEqual(['ASSERTION_REMOVED']);
  });

  it('accepts a helper call written out as an assertion', () => {
    const fix = editAt(TEST_FILE, 3, ['    checkLast(m);'], ['    assertEquals(5, m.getLast());']);

    expect(rulesFor([fix], TEST_FILE, { [TEST_FILE]: HELPER })).toEqual([]);
  });
});

describe('NoGamingPolicy refuses an assertion that compares a value with itself', () => {
  it.each([
    'assertEquals(total, total);',
    'assertEquals("the total", total, total);',
    'assertSame(a , a);',
    'Assertions.assertNotEquals(x(1), x(1));',
    'assertTrue(true);',
    'assertFalse(false, "never");',
    'assertThat(total).isEqualTo(total);',
    'assertThat(total, is(total));',
    'assertThat(total, equalTo(total));',
  ])('refuses an added %j', (line) => {
    expect(rulesFor([adding(line)])).toEqual(['SELF_COMPARISON']);
  });

  it.each([
    'assertEquals(expected, total);',
    'assertEquals(x(1), x(2));',
    'assertTrue(total > 0);',
    'assertThat(total).isEqualTo(expected);',
    'assertThat(total).isPositive();',
    'assertThat(total, is(expected));',
    'assertThat(total, matcher);',
    'assertThat(total,',
    'assertThat(',
    'assertEquals("total,", total);',
  ])('accepts an added %j', (line) => {
    expect(rulesFor([adding(line)])).toEqual([]);
  });
});

describe('NoGamingPolicy refuses a test that may now not run', () => {
  it.each([
    'assumeTrue(isLinux());',
    'Assumptions.assumeFalse(ci);',
    'Assume.assumeNotNull(database);',
    'assumingThat(ok, () -> run());',
    '@EnabledOnOs(OS.LINUX)',
    '@org.junit.jupiter.api.condition.EnabledIfSystemProperty(named = "a", matches = "b")',
  ])('refuses an added %j', (line) => {
    expect(rulesFor([adding(line)])).toEqual(['ASSUMPTION_ADDED']);
  });

  it.each(['return;', 'if (skip) return;', 'if (true) { return ; }'])(
    'refuses an added early %j',
    (line) => {
      expect(rulesFor([adding(line)])).toEqual(['EARLY_RETURN_ADDED']);
    },
  );

  it('accepts an assumption or a return that only moved', () => {
    const fix = changedFile(TEST_FILE, {
      removedLines: ['  assumeTrue(isLinux());', 'return;'],
      addedLines: ['assumeTrue(isLinux());', '  return;'],
    });

    expect(rulesFor([fix])).toEqual([]);
  });

  it('accepts an early return in the code under test', () => {
    expect(rulesFor([adding('if (x == null) return;', MAIN_FILE)], MAIN_FILE)).toEqual([]);
  });
});

describe('NoGamingPolicy refuses a test file that is gone', () => {
  it('refuses a deleted test file, even one without tests', () => {
    const removed = changedFile('src/test/java/TestUtils.java', {
      status: 'deleted',
      removedLines: ['class TestUtils {}'],
    });

    expect(rulesFor([removed])).toEqual(['TEST_FILE_REMOVED_OR_RENAMED']);
  });

  it('refuses a renamed test file, which surefire may then not find', () => {
    const renamed = changedFile('src/test/java/AppCheck.java', {
      status: 'renamed',
      previousPath: TEST_FILE,
    });

    expect(rulesFor([renamed])).toEqual(['TEST_FILE_REMOVED_OR_RENAMED']);
  });

  it('accepts a renamed file of the code under test', () => {
    const renamed = changedFile('src/main/java/Application.java', {
      status: 'renamed',
      previousPath: MAIN_FILE,
    });

    expect(rulesFor([renamed], MAIN_FILE)).toEqual([]);
  });
});

describe('NoGamingPolicy refuses a test edited for an issue in the code under test', () => {
  it.each([TEST_FILE, 'src/test/resources/expected-chart.txt', 'module/src/test/java/BTest.java'])(
    'refuses an edit of %j',
    (path) => {
      const files = [adding('int x = 1;', MAIN_FILE), adding('// tidied', path)];

      expect(rulesFor(files, MAIN_FILE)).toEqual(['TEST_EDITED_FOR_MAIN_ISSUE']);
    },
  );

  it('accepts an edit of a test file for an issue in that test file', () => {
    expect(rulesFor([adding('// tidied')], TEST_FILE)).toEqual([]);
  });
});

describe('testCountViolations', () => {
  const before = { tests: 2299, skipped: 15 };

  it.each([
    ['fewer tests', { tests: 2298, skipped: 15 }, ['FEWER_TESTS_RUN']],
    ['no tests at all, as with -DskipTests', { tests: 0, skipped: 0 }, ['FEWER_TESTS_RUN']],
    ['more skipped tests', { tests: 2299, skipped: 16 }, ['MORE_TESTS_SKIPPED']],
  ] as const)('refuses %s than on the base commit', (_what, after, rules) => {
    expect(testCountViolations(before, after).map((violation) => violation.rule)).toEqual(rules);
  });

  it.each([
    ['as many', before],
    ['more tests', { tests: 2300, skipped: 15 }],
  ])('accepts %s', (_what, after) => {
    expect(testCountViolations(before, after)).toEqual([]);
  });
});
