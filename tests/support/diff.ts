import type { ChangedFile } from '../../src/domain/policies/fix-limits.ts';

/** A regular text file in a diff; the line counts follow the line texts unless overridden. */
export function changedFile(path: string, extra: Partial<ChangedFile> = {}): ChangedFile {
  const addedLines = extra.addedLines ?? [];
  const removedLines = extra.removedLines ?? [];
  return {
    path,
    kind: 'regular',
    linesAdded: addedLines.length,
    linesDeleted: removedLines.length,
    addedLines,
    removedLines,
    binary: false,
    ...extra,
  };
}
