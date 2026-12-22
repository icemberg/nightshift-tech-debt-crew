import { describe, expect, it } from 'vitest';

import {
  annotationNames,
  assertingMethods,
  assignedName,
  callArguments,
  callsIn,
  literalsOf,
} from '../../../src/domain/policies/java-text.ts';

describe('literalsOf', () => {
  it.each([
    ['f(1, 2.5e3, 0xFF, 1_000L)', ['1', '2.5e3', '0xFF', '1_000L']],
    ['f("a, \\"b\\" 7", \'x\', \'\\n\')', ['"a, \\"b\\" 7"', "'x'", "'\\n'"]],
    ['f(true, false, null)', ['true', 'false', 'null']],
    ['f(x1, total)', []],
    ['f(-1, a - 2, b[0]-3)', ['-1', '2', '0', '3']],
    ['return -4;', ['-4']],
    ['-5', ['-5']],
    ['x = - 6', ['-6']],
  ])('reads %j', (line, literals) => {
    expect(literalsOf(line)).toEqual(literals);
  });
});

describe('callsIn', () => {
  it.each([
    ['a.check(b(1))', ['check', 'b']],
    ['$check (a$b(1))', ['$check', 'a$b']],
    ['1 + (2)', []],
  ])('names the calls of %j', (line, names) => {
    expect(callsIn(line).map(({ name }) => name)).toEqual(names);
  });
});

describe('a long hostile line', () => {
  const CHARS = 60_000;

  it.each<[string, (line: string) => unknown, string, unknown]>([
    ['one long name before a sign', literalsOf, `${'a'.repeat(CHARS)}- -1`, ['1']],
    ['one long name that gets no value', assignedName, `${'a'.repeat(CHARS)}. = 1`, undefined],
    ['a string of escaped quotes without an end', literalsOf, `"${'\\"'.repeat(CHARS / 2)}`, []],
    ['a character of them without an end', literalsOf, `'${"\\'".repeat(CHARS / 2)}`, []],
    ['one long name with dollar signs', callsIn, 'a$'.repeat(CHARS / 2), []],
  ])('is read quickly: %s', (_what, read, line, expected) => {
    const started = performance.now();

    expect(read(line)).toEqual(expected);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

describe('callArguments', () => {
  const argumentsOf = (line: string) => callArguments(line, callsIn(line)[0]!.open)?.args;

  it.each([
    ['f()', []],
    ['f(a, g(b, c), new int[] {1, 2})', ['a', 'g(b, c)', 'new int[] {1, 2}']],
    ['f("a, \\") b", \',\')', ['"a, \\") b"', "','"]],
  ])('splits %j', (line, args) => {
    expect(argumentsOf(line)).toEqual(args);
  });

  it.each(['f(a,', 'f(a // )', 'f("a)'])('finds no end of %j on the line', (line) => {
    expect(argumentsOf(line)).toBeUndefined();
  });
});

describe('assignedName', () => {
  it.each([
    ['static final long EXPECTED = 1L;', 'EXPECTED'],
    ['total=2;', 'total'],
    ['String s = "a = b";', 's'],
    ['if (a == b || a != c || a <= d || a >= e) {', undefined],
    ['f("x = 1"); // y = 2', undefined],
    ['values[0] = 1;', undefined],
    ['int max_1$ \t= 2;', 'max_1$'],
    ['= 1', undefined],
  ])('reads %j', (line, name) => {
    expect(assignedName(line)).toBe(name);
  });
});

describe('annotationNames', () => {
  it('gives simple names in lower case', () => {
    expect(annotationNames('@Test @org.junit.Ignore("x") void t()')).toEqual(['test', 'ignore']);
  });
});

describe('assertingMethods', () => {
  const find = (...lines: string[]) => [
    ...assertingMethods(lines.join('\n'), (line) => line.includes('assert')),
  ];

  it('finds the methods whose body asserts, and no others', () => {
    const found = find(
      'class AppTest {',
      '  private void check(int a)',
      '  {',
      '    if (a > 0) {',
      '      assertEquals(1, a);',
      '    }',
      '  }',
      '  int build(int a) {',
      '    String brace = "}"; // }',
      '    return make(a);',
      '  }',
      '  void oneLine() { assertTrue(ok()); }',
      '}',
    );

    expect(found).toEqual(['check', 'oneLine']);
  });

  it('takes a statement for no method', () => {
    const found = find(
      'for (int a : list) {',
      'assertTrue(a);',
      '}',
      'return check(a) {',
      'assertTrue(b);',
      '}',
      'Runnable r = make(a) {',
      'assertTrue(c);',
      '}',
      '} catch (Error e) {',
      'assertTrue(d);',
      '}',
    );

    expect(found).toEqual([]);
  });
});
