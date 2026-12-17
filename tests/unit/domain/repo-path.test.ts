import { describe, expect, it } from 'vitest';

import {
  isOutsideRepo,
  isUnderPrefix,
  normalizeRepoPath,
} from '../../../src/domain/policies/repo-path.ts';

describe('normalizeRepoPath', () => {
  it.each([
    ['src\\main\\App.java', 'src/main/App.java'],
    ['./src/App.java', 'src/App.java'],
    ['src//main/./App.java', 'src/main/App.java'],
    ['src/tmp/../App.java', 'src/App.java'],
  ])('turns %j into %j', (path, expected) => {
    expect(normalizeRepoPath(path)).toBe(expected);
  });
});

describe('isOutsideRepo', () => {
  it.each([
    '../x',
    'a/../../x',
    '..\\x',
    '/etc/passwd',
    'C:\\x',
    'c:x',
    '\\\\server\\share\\x',
    '',
    '.',
    'a/..',
  ])('is true for %j', (path) => {
    expect(isOutsideRepo(path)).toBe(true);
  });

  it.each(['src/App.java', 'a/../b', './a', 'a//b', '..a/b', 'a/b..'])(
    'is false for %j',
    (path) => {
      expect(isOutsideRepo(path)).toBe(false);
    },
  );
});

describe('isUnderPrefix', () => {
  it.each([
    ['gen/A.java', 'gen'],
    ['gen/A.java', 'gen/'],
    ['GEN\\sub\\A.java', 'gen'],
    ['gen', 'gen'],
    ['src/gen/A.java', './src/gen'],
  ])('puts %j under %j', (path, prefix) => {
    expect(isUnderPrefix(path, prefix)).toBe(true);
  });

  it.each([
    ['generated/A.java', 'gen'],
    ['src/gen/A.java', 'gen'],
    ['A.java', 'src/A.java/x'],
    ['A.java', ''],
    ['A.java', '/'],
  ])('does not put %j under %j', (path, prefix) => {
    expect(isUnderPrefix(path, prefix)).toBe(false);
  });
});
