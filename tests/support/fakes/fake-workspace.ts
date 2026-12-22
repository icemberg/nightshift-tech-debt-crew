import { createHash } from 'node:crypto';

import { PermanentError } from '../../../src/domain/errors.ts';
import type { FixTaskState } from '../../../src/domain/model/fix-task.ts';
import { assertPublishable, BRANCH_PREFIX } from '../../../src/domain/policies/branch-policy.ts';
import type {
  ChangedFile,
  ChangedFileKind,
  DiffStats,
  Hunk,
} from '../../../src/domain/policies/fix-limits.ts';
import { testFilePaths } from '../../../src/domain/policies/test-weakening.ts';
import type {
  AttemptCommit,
  HiddenChanges,
  PublishResult,
  RecordedFix,
  Workspace,
} from '../../../src/domain/ports/workspace.ts';
import { compareCodeUnits } from '../../../src/infrastructure/compare-code-units.ts';
import { settle } from './settle.ts';

export interface FakeFile {
  readonly content: string;
  readonly kind: ChangedFileKind;
  readonly binary: boolean;
}

export interface FakeCommit {
  readonly sha: string;
  readonly parent: string | undefined;
  readonly message: string;
  readonly files: ReadonlyMap<string, FakeFile>;
}

export interface FakePush {
  readonly branch: string;
  readonly sha: string;
}

export interface FakeWorkspaceOptions {
  readonly defaultBranch?: string;
  readonly files?: Readonly<Record<string, string>>;
}

/**
 * An in-memory repository with one working tree and a remote. Commits carry the attempt trailer,
 * so a replayed step behaves as the Workspace contract requires.
 */
export class FakeWorkspace implements Workspace {
  public readonly defaultBranch: string;
  private readonly commits = new Map<string, FakeCommit>();
  private readonly branches = new Map<string, string>();
  private readonly remote = new Map<string, string>();
  private readonly pushLog: FakePush[] = [];
  private checkedOut: string;
  private tree: Map<string, FakeFile>;
  private watching: string | undefined;
  private readonly changedSettings = new Set<string>();
  private readonly newIgnored = new Set<string>();

  public constructor(options: FakeWorkspaceOptions = {}) {
    this.defaultBranch = options.defaultBranch ?? 'main';
    const files = new Map(
      Object.entries(options.files ?? {}).map(
        ([path, content]) => [path, textFile(content)] as const,
      ),
    );
    const root = this.addCommit(undefined, 'Initial commit', files);
    this.branches.set(this.defaultBranch, root.sha);
    this.remote.set(this.defaultBranch, root.sha);
    this.checkedOut = this.defaultBranch;
    this.tree = new Map(files);
  }

  public prepareBranch(task: FixTaskState): Promise<void> {
    return settle(() => {
      const tip = this.branches.has(task.branch) ? this.tipOf(task.branch) : undefined;
      const keep = tip !== undefined && hasTrailer(tip, attemptTrailer(task));
      const base = keep ? tip : this.tipOf(this.defaultBranch);
      this.branches.set(task.branch, base.sha);
      this.checkedOut = task.branch;
      this.tree = new Map(base.files);
    });
  }

  public watchHiddenChanges(task: FixTaskState): Promise<void> {
    return settle(() => {
      this.checkedOutTip(task);
      this.watching = attemptTrailer(task);
      this.changedSettings.clear();
      this.newIgnored.clear();
    });
  }

  public undoHiddenChanges(task: FixTaskState): Promise<HiddenChanges> {
    return settle((): HiddenChanges => {
      this.checkedOutTip(task);
      if (this.watching !== attemptTrailer(task)) {
        throw new PermanentError('NOT_WATCHED', 'Nothing was watched for this attempt');
      }
      this.watching = undefined;
      const hidden = { gitSettings: [...this.changedSettings], ignoredFiles: [...this.newIgnored] };
      this.changedSettings.clear();
      this.newIgnored.clear();
      return Object.freeze(hidden);
    });
  }

  public diffStats(task: FixTaskState): Promise<DiffStats> {
    return settle(() => {
      return diffBetween(this.checkedOutTip(task).files, this.tree);
    });
  }

  public readFiles(
    task: FixTaskState,
    paths: readonly string[],
  ): Promise<ReadonlyMap<string, string>> {
    return settle(() => {
      this.checkedOutTip(task);
      const found = paths.flatMap((path) => {
        const file = this.tree.get(path);
        return file === undefined ? [] : [[path, file.content] as const];
      });
      return new Map(found);
    });
  }

  public commitFix(task: FixTaskState, message: string): Promise<string> {
    return settle(() => {
      const tip = this.checkedOutTip(task);
      const trailer = attemptTrailer(task);
      if (hasTrailer(tip, trailer)) {
        return tip.sha;
      }
      if (sameTree(tip.files, this.tree)) {
        const detail = `Nothing to commit on ${JSON.stringify(task.branch)}`;
        throw new PermanentError('NOTHING_TO_COMMIT', detail);
      }
      const commit = this.addCommit(tip.sha, `${message}\n\n${trailer}`, new Map(this.tree));
      this.branches.set(task.branch, commit.sha);
      return commit.sha;
    });
  }

  public attemptCommit(task: FixTaskState): Promise<AttemptCommit | undefined> {
    return settle(() => {
      const tip = this.branches.has(task.branch) ? this.tipOf(task.branch) : undefined;
      if (tip === undefined || !hasTrailer(tip, attemptTrailer(task))) {
        return undefined;
      }
      const before = this.commits.get(tip.parent ?? '')?.files ?? new Map<string, FakeFile>();
      const diff = diffBetween(before, tip.files);
      return Object.freeze({ sha: tip.sha, parent: tip.parent ?? '', diff });
    });
  }

  public recordedFix(sha: string): Promise<RecordedFix | undefined> {
    return settle(() => {
      const commit = this.commits.get(sha);
      const before = this.commits.get(commit?.parent ?? '');
      if (commit === undefined || before === undefined) {
        return undefined;
      }
      const diff = diffBetween(before.files, commit.files);
      const texts = testFilePaths(diff).map(
        (path) => [path, commit.files.get(path)?.content ?? ''] as const,
      );
      return Object.freeze({ diff, testFileTexts: new Map(texts) });
    });
  }

  public reset(task: FixTaskState): Promise<void> {
    return settle(() => {
      this.tree = new Map(this.checkedOutTip(task).files);
    });
  }

  public publish(task: FixTaskState): Promise<PublishResult> {
    return settle((): PublishResult => {
      assertPublishable(task.branch, this.defaultBranch);
      const { sha } = this.tipOf(task.branch);
      if (this.remote.get(task.branch) === sha) {
        return { sha, pushed: false };
      }
      this.remote.set(task.branch, sha);
      this.pushLog.push(Object.freeze({ branch: task.branch, sha }));
      return { sha, pushed: true };
    });
  }

  public publishedBranches(): Promise<readonly string[]> {
    return settle(() => [...this.remote.keys()].filter((name) => name.startsWith(BRANCH_PREFIX)));
  }

  /** Writes a file in the working tree, as the fixer or a test would. */
  public writeFile(path: string, content: string | FakeFile): void {
    this.tree.set(path, typeof content === 'string' ? textFile(content) : content);
  }

  public deleteFile(path: string): void {
    this.tree.delete(path);
  }

  /** Applies edits to the working tree: a string writes the file, null deletes it. */
  public edit(edits: Readonly<Record<string, string | null>>): void {
    for (const [path, content] of Object.entries(edits)) {
      if (content === null) {
        this.deleteFile(path);
      } else {
        this.writeFile(path, content);
      }
    }
  }

  public readFile(path: string): string | undefined {
    return this.tree.get(path)?.content;
  }

  /** As the fixer would: changes a git setting, which no diff shows. */
  public changeGitSetting(path: string): void {
    this.changedSettings.add(path);
  }

  /** As the fixer would: creates a file that git ignores, which no diff shows. */
  public createIgnoredFile(path: string): void {
    this.newIgnored.add(path);
  }

  /** The tip of the default branch. */
  public get baseSha(): string {
    return this.tipOf(this.defaultBranch).sha;
  }

  /** The branch the working tree is on. */
  public get branch(): string {
    return this.checkedOut;
  }

  /** The commits on the branch that the default branch does not have, newest first. */
  public commitsOn(branch: string): readonly FakeCommit[] {
    const stop = this.branches.get(this.defaultBranch);
    const found: FakeCommit[] = [];
    let commit = this.commits.get(this.branches.get(branch) ?? '');
    while (commit !== undefined && commit.sha !== stop) {
      found.push(commit);
      commit = this.commits.get(commit.parent ?? '');
    }
    return found;
  }

  public remoteSha(branch: string): string | undefined {
    return this.remote.get(branch);
  }

  public pushes(): readonly FakePush[] {
    return [...this.pushLog];
  }

  private addCommit(
    parent: string | undefined,
    message: string,
    files: ReadonlyMap<string, FakeFile>,
  ): FakeCommit {
    const identity = JSON.stringify([parent ?? '', message, this.commits.size, [...files]]);
    // A 40-hex id like a git SHA-1, derived with sha256 (not a security use, but no weak hash).
    const sha = createHash('sha256').update(identity).digest('hex').slice(0, 40);
    const commit = Object.freeze({ sha, parent, message, files });
    this.commits.set(sha, commit);
    return commit;
  }

  private tipOf(branch: string): FakeCommit {
    const commit = this.commits.get(this.branches.get(branch) ?? '');
    if (commit === undefined) {
      throw new PermanentError('BRANCH_NOT_FOUND', `No branch ${JSON.stringify(branch)}`);
    }
    return commit;
  }

  private checkedOutTip(task: FixTaskState): FakeCommit {
    if (task.branch !== this.checkedOut) {
      const detail = `${JSON.stringify(task.branch)} is not checked out; call prepareBranch first`;
      throw new PermanentError('BRANCH_NOT_PREPARED', detail);
    }
    return this.tipOf(task.branch);
  }
}

function textFile(content: string): FakeFile {
  return Object.freeze({ content, kind: 'regular', binary: false });
}

function attemptTrailer(task: FixTaskState): string {
  return `Nightshift-Attempt: ${task.issue.key}/${String(task.attempts.length)}`;
}

function hasTrailer(commit: FakeCommit, trailer: string): boolean {
  return commit.message.split('\n').includes(trailer);
}

function sameFile(left: FakeFile | undefined, right: FakeFile | undefined): boolean {
  return (
    left?.content === right?.content && left?.kind === right?.kind && left?.binary === right?.binary
  );
}

function sameTree(
  left: ReadonlyMap<string, FakeFile>,
  right: ReadonlyMap<string, FakeFile>,
): boolean {
  return (
    left.size === right.size && [...left].every(([path, file]) => sameFile(file, right.get(path)))
  );
}

function diffBetween(
  before: ReadonlyMap<string, FakeFile>,
  after: ReadonlyMap<string, FakeFile>,
): DiffStats {
  const paths = [...new Set([...before.keys(), ...after.keys()])].sort(compareCodeUnits);
  const files = paths.flatMap((path) => changedFile(path, before.get(path), after.get(path)));
  return Object.freeze({ files: Object.freeze(files) });
}

function changedFile(
  path: string,
  before: FakeFile | undefined,
  after: FakeFile | undefined,
): ChangedFile[] {
  if (sameFile(before, after)) {
    return [];
  }
  const binary = before?.binary === true || after?.binary === true;
  const oldLines = binary ? [] : linesOf(before);
  const newLines = binary ? [] : linesOf(after);
  const { hunks, removedLines, addedLines } = oneHunk(oldLines, newLines);
  const kind = after?.kind ?? before?.kind ?? 'regular';
  const status = before === undefined ? 'added' : after === undefined ? 'deleted' : 'modified';
  return [
    {
      path,
      status,
      kind,
      linesAdded: addedLines.length,
      linesDeleted: removedLines.length,
      addedLines,
      removedLines,
      hunks,
      binary,
    },
  ];
}

/**
 * The change as one hunk, from the first line that differs to the last: a coarser diff than git's for edits
 * far apart, but numbered as git numbers a hunk.
 */
function oneHunk(
  oldLines: readonly string[],
  newLines: readonly string[],
): { hunks: Hunk[]; removedLines: string[]; addedLines: string[] } {
  let prefix = 0;
  while (
    prefix < Math.min(oldLines.length, newLines.length) &&
    oldLines.at(prefix) === newLines.at(prefix)
  ) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < Math.min(oldLines.length, newLines.length) - prefix &&
    oldLines.at(-1 - suffix) === newLines.at(-1 - suffix)
  ) {
    suffix += 1;
  }
  const removedLines = oldLines.slice(prefix, oldLines.length - suffix);
  const addedLines = newLines.slice(prefix, newLines.length - suffix);
  const start = (count: number): number => (count === 0 ? prefix : prefix + 1);
  const hunk = {
    oldStart: start(removedLines.length),
    oldCount: removedLines.length,
    newStart: start(addedLines.length),
    newCount: addedLines.length,
  };
  const changed = removedLines.length > 0 || addedLines.length > 0;
  return { hunks: changed ? [hunk] : [], removedLines, addedLines };
}

/** The file's lines; a final newline ends the last line rather than starting an empty one. */
function linesOf(file: FakeFile | undefined): string[] {
  const content = file?.content ?? '';
  if (content === '') {
    return [];
  }
  return (content.endsWith('\n') ? content.slice(0, -1) : content).split('\n');
}
