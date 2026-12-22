import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { DiffStats } from '../../../src/domain/policies/fix-limits.ts';
import { parseTreeDiff } from '../../../src/infrastructure/git/tree-diff.ts';
import { gitRepository, writeTree, type TreeEntry } from '../../support/git-workspace.ts';
import { TempGitRepo } from '../../support/temp-git-repo.ts';

const A_SUBMODULE = 'c0ffee'.padEnd(40, '0');

describe('the diff of two trees', { timeout: 60_000 }, () => {
  let repo: TempGitRepo;

  beforeAll(async () => {
    repo = await TempGitRepo.create();
  }, 60_000);

  afterAll(() => {
    repo.cleanup();
  });

  async function diff(
    before: readonly TreeEntry[],
    after: readonly TreeEntry[],
  ): Promise<DiffStats['files']> {
    const from = await writeTree(repo, before);
    const to = await writeTree(repo, after);
    return (await gitRepository(repo).diff(from, to)).files;
  }

  it('keeps odd file names exactly as they are', async () => {
    const names = [
      '-rf',
      ' leading space',
      'caf\u00e9/\u65e5\u672c.java',
      'quote".txt',
      'tab\there',
      'two\nlines',
    ];

    const files = await diff(
      [],
      names.map((path) => ({ path, content: 'x\n' })),
    );

    expect(files.map((file) => file.path).sort()).toEqual([...names].sort());
    expect(files.every((file) => file.addedLines.join() === 'x')).toBe(true);
  });

  it('reports a rename with its old path and only the changed lines', async () => {
    const lines = Array.from({ length: 20 }, (_, index) => `line ${String(index)}`);
    const before = `${lines.join('\n')}\n`;

    const files = await diff(
      [{ path: 'Old\tName.java', content: before }],
      [{ path: 'New Name.java', content: before.replace('line 3\n', 'line three\n') }],
    );

    expect(files).toEqual([
      {
        path: 'New Name.java',
        previousPath: 'Old\tName.java',
        status: 'renamed',
        kind: 'regular',
        linesAdded: 1,
        linesDeleted: 1,
        addedLines: ['line three'],
        removedLines: ['line 3'],
        hunks: [{ oldStart: 4, oldCount: 1, newStart: 4, newCount: 1 }],
        binary: false,
      },
    ]);
  });

  it('reports a binary file without line texts', async () => {
    const files = await diff([], [{ path: 'logo.png', content: 'a\0b\n' }]);

    expect(files).toEqual([
      {
        path: 'logo.png',
        status: 'added',
        kind: 'regular',
        linesAdded: 0,
        linesDeleted: 0,
        addedLines: [],
        removedLines: [],
        hunks: [],
        binary: true,
      },
    ]);
  });

  it('numbers each hunk as git does, and says which files were added, changed or deleted', async () => {
    const lines = (...texts: string[]): string => `${texts.join('\n')}\n`;

    const files = await diff(
      [
        { path: 'App.java', content: lines('a', 'b', 'c', 'd', 'e') },
        { path: 'Gone.java', content: lines('x', 'y') },
      ],
      [
        { path: 'App.java', content: lines('a', 'B', 'c', 'd', 'e', 'f') },
        { path: 'New.java', content: lines('n') },
      ],
    );

    expect(files.map(({ path, status, hunks }) => ({ path, status, hunks }))).toEqual([
      {
        path: 'App.java',
        status: 'modified',
        hunks: [
          { oldStart: 2, oldCount: 1, newStart: 2, newCount: 1 },
          { oldStart: 5, oldCount: 0, newStart: 6, newCount: 1 },
        ],
      },
      {
        path: 'Gone.java',
        status: 'deleted',
        hunks: [{ oldStart: 1, oldCount: 2, newStart: 0, newCount: 0 }],
      },
      {
        path: 'New.java',
        status: 'added',
        hunks: [{ oldStart: 0, oldCount: 0, newStart: 1, newCount: 1 }],
      },
    ]);
  });

  it.each([
    ['a new symlink', [], '120000', 'symlink'],
    ['a removed symlink', '120000', [], 'symlink'],
    ['a file that became a symlink', '100644', '120000', 'symlink'],
    ['a symlink that became a file', '120000', '100644', 'symlink'],
    ['a new submodule', [], '160000', 'submodule'],
    ['a file that became a submodule', '100644', '160000', 'submodule'],
  ] as const)('reports %s', async (_what, from, to, kind) => {
    const entries = (mode: typeof from | typeof to): readonly TreeEntry[] =>
      typeof mode === 'string'
        ? [{ path: 'target', mode, content: mode === '160000' ? A_SUBMODULE : `as ${mode}` }]
        : [];
    const neighbour = { path: 'zz-after.txt', content: 'plain\n' };

    const files = await diff(entries(from), [...entries(to), neighbour]);

    // The file after it still gets its own lines: a type change has two sections in the patch.
    expect(files.map(({ path, kind: found }) => [path, found])).toEqual([
      ['target', kind],
      ['zz-after.txt', 'regular'],
    ]);
    expect(files.at(-1)?.addedLines).toEqual(['plain']);
  });

  it('takes lines that look like diff headers for what they are', async () => {
    const added = [
      '+diff --git a/x b/x',
      'diff --git a/x b/x',
      '@@ -1 +1 @@',
      '\\ No newline',
      '++ b/x',
    ];
    const removed = ['- a/x', '-- a/x', '@@ -9,9 +9,9 @@'];

    const files = await diff(
      [{ path: 'App.java', content: `${removed.join('\n')}\n` }],
      [{ path: 'App.java', content: added.join('\n') }],
    );

    expect(files).toMatchObject([{ addedLines: added, removedLines: removed }]);
  });

  it('reports changed modes and empty files, which have no lines', async () => {
    const files = await diff(
      [{ path: 'run.sh', content: 'x\n' }],
      [{ path: 'empty.txt' }, { path: 'run.sh', mode: '100755', content: 'x\n' }],
    );

    expect(files.map((file) => [file.path, file.linesAdded, file.linesDeleted])).toEqual([
      ['empty.txt', 0, 0],
      ['run.sh', 0, 0],
    ]);
  });

  it('reads no difference as no files', () => {
    expect(parseTreeDiff('', '').files).toEqual([]);
  });
});

describe('parseTreeDiff', () => {
  const ids = `${'a'.repeat(40)} ${'b'.repeat(40)}`;
  const summary = `:100644 100644 ${ids} M\0App.java\x001\t0\tApp.java\0`;
  const patch = 'diff --git a/App.java b/App.java\n@@ -1,0 +2 @@\n+new\n';

  it('reads a summary and a patch that agree', () => {
    expect(parseTreeDiff(summary, patch).files).toMatchObject([
      { path: 'App.java', addedLines: ['new'] },
    ]);
  });

  it.each([
    ['a patch with no lines', summary, 'diff --git a/App.java b/App.java\n'],
    ['a missing section', summary, ''],
    ['an extra section', summary, `${patch}diff --git a/B.java b/B.java\n`],
    [
      'a hunk that ends early',
      summary,
      'diff --git a/App.java b/App.java\n@@ -1,0 +2,3 @@\n+new\n',
    ],
    ['a summary with no counts', summary.slice(0, summary.indexOf('1\t0')), patch],
    ['a summary that ends early', summary.slice(0, summary.indexOf('App.java') - 1), patch],
    ['counts for another file', summary.replace('\tApp.java', '\tB.java'), patch],
    ['an unknown raw record', summary.replace('100644', 'abc'), patch],
    ['an unknown count record', summary.replace('1\t0', 'one'), patch],
    ['records left over', `${summary}1\t0\tB.java\0`, patch],
  ])('stops at %s', (_what, badSummary, badPatch) => {
    expect(() => parseTreeDiff(badSummary, badPatch)).toThrow(
      expect.objectContaining({ code: 'DIFF_UNREADABLE' }),
    );
  });
});
