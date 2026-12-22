import { PermanentError } from '../../domain/errors.ts';
import type {
  ChangedFile,
  ChangedFileKind,
  ChangeStatus,
  DiffStats,
  Hunk,
} from '../../domain/policies/fix-limits.ts';

/** One file's record in `git diff-tree --raw -z`. */
interface RawChange {
  readonly path: string;
  readonly previousPath: string | undefined;
  readonly status: ChangeStatus;
  readonly kind: ChangedFileKind;
  /** A file that becomes another type (a symlink) shows in the patch as a deletion and a creation. */
  readonly sections: 1 | 2;
}

/** One file's record in `git diff-tree --numstat -z`; undefined counts mean a binary file. */
interface LineCounts {
  readonly added: number | undefined;
  readonly deleted: number | undefined;
}

interface PatchLines {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly hunks: readonly Hunk[];
}

const RAW_RECORD = /^:(\d{6}) (\d{6}) [\da-f]+ [\da-f]+ ([A-Z])\d*$/;
const COUNT_RECORD = /^(\d+|-)\t(\d+|-)\t/;
const HUNK_HEADER = /^@@ -([\d,]+) \+([\d,]+) @@/;
const SYMLINK_MODE = '120000';
const SUBMODULE_MODE = '160000';
const NO_LINES: PatchLines = { added: [], removed: [], hunks: [] };
const STATUSES: ReadonlyMap<string, ChangeStatus> = new Map([
  ['A', 'added'],
  ['D', 'deleted'],
  ['R', 'renamed'],
]);

/**
 * Reads the diff of two trees. `summary` is the output of `git diff-tree --raw --numstat -z` and gives
 * the exact paths, modes and counts; `patch` is the same diff with `--patch --unified=0` and gives
 * only the line texts. The two must agree.
 *
 * @throws PermanentError DIFF_UNREADABLE when they do not, so no change can pass unseen.
 */
export function parseTreeDiff(summary: string, patch: string): DiffStats {
  const changes = parseSummary(summary);
  const sections = parsePatch(patch);
  let next = 0;
  const files = changes.map(([change, counts]) => {
    const own = sections.slice(next, next + change.sections);
    next += change.sections;
    return changedFile(change, counts, own);
  });
  if (next !== sections.length) {
    throw unreadable('the patch does not list the same files');
  }
  return Object.freeze({ files: Object.freeze(files) });
}

function changedFile(
  change: RawChange,
  counts: LineCounts,
  sections: readonly PatchLines[],
): ChangedFile {
  const { path, previousPath, status, kind } = change;
  const binary = counts.added === undefined || counts.deleted === undefined;
  const addedLines = binary ? [] : sections.flatMap((section) => section.added);
  const removedLines = binary ? [] : sections.flatMap((section) => section.removed);
  const hunks = binary ? [] : sections.flatMap((section) => section.hunks);
  const linesAdded = counts.added ?? 0;
  const linesDeleted = counts.deleted ?? 0;
  if (addedLines.length !== linesAdded || removedLines.length !== linesDeleted) {
    throw unreadable(`the line counts of ${JSON.stringify(path)} do not match`);
  }
  return Object.freeze({
    path,
    ...(previousPath === undefined ? {} : { previousPath }),
    status,
    kind,
    linesAdded,
    linesDeleted,
    addedLines: Object.freeze(addedLines),
    removedLines: Object.freeze(removedLines),
    hunks: Object.freeze(hunks),
    binary,
  });
}

/** All raw records come first, then one count record for each, in the same order. */
function parseSummary(summary: string): (readonly [RawChange, LineCounts])[] {
  const fields = summary.split('\0');
  let position = 0;
  const take = (): string => {
    const field = fields.at(position);
    if (field === undefined) {
      throw unreadable('the summary ends early');
    }
    position += 1;
    return field;
  };
  const changes: RawChange[] = [];
  while (fields.at(position)?.startsWith(':') === true) {
    changes.push(readRawChange(take));
  }
  const files = changes.map((change) => [change, readCounts(take, change)] as const);
  if (take() !== '' || position !== fields.length) {
    throw unreadable('the summary has unknown records');
  }
  return files;
}

function readRawChange(take: () => string): RawChange {
  const [, oldMode, newMode, status] = RAW_RECORD.exec(take()) ?? [];
  if (status === undefined) {
    throw unreadable('a raw record has an unknown form');
  }
  const firstPath = take();
  const renamed = status === 'R';
  return {
    path: renamed ? take() : firstPath,
    previousPath: renamed ? firstPath : undefined,
    status: STATUSES.get(status) ?? 'modified',
    kind: kindOf([oldMode, newMode]),
    sections: status === 'T' ? 2 : 1,
  };
}

function readCounts(take: () => string, change: RawChange): LineCounts {
  const record = take();
  const [prefix, added, deleted] = COUNT_RECORD.exec(record) ?? [];
  if (prefix === undefined) {
    throw unreadable('a count record has an unknown form');
  }
  // A renamed file has an empty path here, then its old and new path as fields of their own.
  const paths =
    change.previousPath === undefined ? [record.slice(prefix.length)] : [take(), take()];
  if (paths.at(-1) !== change.path) {
    throw unreadable('the raw and count records do not list the same files');
  }
  return { added: countOf(added), deleted: countOf(deleted) };
}

function countOf(text: string | undefined): number | undefined {
  return text === '-' ? undefined : Number(text);
}

/** Special when either side is: replacing a symlink by a file is as suspect as adding one. */
function kindOf(modes: readonly (string | undefined)[]): ChangedFileKind {
  if (modes.includes(SUBMODULE_MODE)) {
    return 'submodule';
  }
  return modes.includes(SYMLINK_MODE) ? 'symlink' : 'regular';
}

/**
 * The line texts of each `diff --git` section. Lines inside a hunk are taken by the counts in its
 * header, never by how they look, so a line such as `+diff --git` cannot pass for a new section.
 */
function parsePatch(patch: string): PatchLines[] {
  const lines = patch.split('\n');
  const sections: PatchLines[] = [];
  let position = 0;
  while (position < lines.length) {
    const line = lines.at(position) ?? '';
    position += 1;
    const hunk = HUNK_HEADER.exec(line);
    if (line.startsWith('diff --git ')) {
      sections.push(NO_LINES);
    } else if (hunk !== null) {
      const read = hunkOf(hunk[1], hunk[2]);
      const removed = readLines(lines, position, { sign: '-', count: read.oldCount });
      const added = readLines(lines, removed.next, { sign: '+', count: read.newCount });
      position = added.next;
      const section = sections.pop() ?? NO_LINES;
      sections.push({
        added: section.added.concat(added.texts),
        removed: section.removed.concat(removed.texts),
        hunks: [...section.hunks, read],
      });
    }
  }
  return sections;
}

/** The hunk of a header's two ranges, such as `12,3`; git leaves the count out when it is 1. */
function hunkOf(oldRange: string | undefined, newRange: string | undefined): Hunk {
  const [oldStart, oldCount] = rangeOf(oldRange);
  const [newStart, newCount] = rangeOf(newRange);
  return Object.freeze({ oldStart, oldCount, newStart, newCount });
}

function rangeOf(range: string | undefined): readonly [number, number] {
  const [start = '0', count = '1'] = (range ?? '').split(',');
  return [Number(start), Number(count)];
}

function readLines(
  lines: readonly string[],
  from: number,
  expected: { readonly sign: '+' | '-'; readonly count: number },
): { readonly texts: string[]; readonly next: number } {
  const block = lines.slice(from, from + expected.count);
  if (block.length !== expected.count || !block.every((line) => line.startsWith(expected.sign))) {
    throw unreadable('a hunk does not hold the lines its header announces');
  }
  // `\ No newline at end of file` follows the last line it is about, and is not a line itself.
  const hasNote = expected.count > 0 && lines.at(from + expected.count)?.startsWith('\\ ') === true;
  return {
    texts: block.map((line) => line.slice(1)),
    next: from + expected.count + (hasNote ? 1 : 0),
  };
}

function unreadable(detail: string): PermanentError {
  return new PermanentError('DIFF_UNREADABLE', `Cannot read the diff: ${detail}`);
}
