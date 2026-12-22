import { describe, expect, it } from 'vitest';

import {
  issueLocalityProblem,
  MAX_LINES_FROM_ISSUE,
} from '../../src/domain/policies/issue-locality.ts';
import { changedFile, editAt, hunk } from '../support/diff.ts';

// A fix must change the code the issue is about, not something else that happens to make it go away.

const APP = 'src/main/java/App.java';
const ISSUE = { component: APP, line: 100 };

describe('issueLocalityProblem', () => {
  it('allows at most 40 lines between a change and the line of the issue', () => {
    expect(MAX_LINES_FROM_ISSUE).toBe(40);
  });

  it.each([
    ['on the line', 100],
    ['40 lines above it', 60],
    ['40 lines below it', 140],
  ])('accepts a change %s', (_where, line) => {
    expect(
      issueLocalityProblem(ISSUE, { files: [editAt(APP, line, ['a'], ['b'])] }),
    ).toBeUndefined();
  });

  it('accepts a long change that reaches the line', () => {
    const fix = changedFile(APP, { hunks: [hunk(20, 81, 20, 1)] });

    expect(issueLocalityProblem(ISSUE, { files: [fix] })).toBeUndefined();
  });

  it('accepts lines added right after the line of the issue', () => {
    expect(
      issueLocalityProblem(ISSUE, { files: [editAt(APP, 101, [], ['x();'])] }),
    ).toBeUndefined();
  });

  it.each([
    ['41 lines above it', 59],
    ['41 lines below it', 141],
  ])('refuses a change %s', (_where, line) => {
    const problem = issueLocalityProblem(ISSUE, { files: [editAt(APP, line, ['a'], ['b'])] });

    expect(problem).toBe(
      `The fix does not change "${APP}" within 40 lines of line 100, where the issue is`,
    );
  });

  it('refuses a fix that leaves the file of the issue alone', () => {
    const elsewhere = editAt('src/main/java/Other.java', 100, ['a'], ['b']);

    expect(issueLocalityProblem(ISSUE, { files: [elsewhere] })).toBe(
      `The fix does not change "${APP}", where the issue is`,
    );
  });

  it('accepts any change in the file of an issue without a line', () => {
    const fix = editAt(APP, 900, ['a'], ['b']);

    expect(issueLocalityProblem({ component: APP }, { files: [fix] })).toBeUndefined();
  });

  it('finds the file under its old name, and whatever its separators or case', () => {
    const renamed = changedFile('src/main/java/Application.java', {
      status: 'renamed',
      previousPath: 'SRC\\main\\java\\App.java',
      hunks: [hunk(100, 1, 100, 1)],
    });

    expect(issueLocalityProblem(ISSUE, { files: [renamed] })).toBeUndefined();
  });
});
