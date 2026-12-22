import type { ChangedFile, Hunk } from '../../src/domain/policies/fix-limits.ts';

/** A modified regular text file in a diff; the line counts follow the line texts unless overridden. */
export function changedFile(path: string, extra: Partial<ChangedFile> = {}): ChangedFile {
  const addedLines = extra.addedLines ?? [];
  const removedLines = extra.removedLines ?? [];
  return {
    path,
    status: 'modified',
    kind: 'regular',
    linesAdded: addedLines.length,
    linesDeleted: removedLines.length,
    addedLines,
    removedLines,
    hunks: [],
    binary: false,
    ...extra,
  };
}

/** One hunk of a `--unified=0` diff, as git numbers it. */
export function hunk(oldStart: number, oldCount: number, newStart: number, newCount: number): Hunk {
  return { oldStart, oldCount, newStart, newCount };
}

/** A file whose lines changed in one place, from `line` on in both versions. */
export function editAt(
  path: string,
  line: number,
  removedLines: readonly string[],
  addedLines: readonly string[],
): ChangedFile {
  const at = (count: number): number => (count === 0 ? line - 1 : line);
  const only = hunk(
    at(removedLines.length),
    removedLines.length,
    at(addedLines.length),
    addedLines.length,
  );
  return changedFile(path, { removedLines, addedLines, hunks: [only] });
}
