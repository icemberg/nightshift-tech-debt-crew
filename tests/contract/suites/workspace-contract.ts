import { describe, expect, it } from 'vitest';

import { PermanentError, ProtectedBranchError } from '../../../src/domain/errors.ts';
import type { FixTaskState } from '../../../src/domain/model/fix-task.ts';
import type { Workspace } from '../../../src/domain/ports/workspace.ts';
import { drive, taskIn } from '../../support/domain.ts';
import {
  rejectionOf,
  subjectPerTest,
  type ContractOptions,
  type ContractSubject,
} from './contract.ts';

export interface WorkspaceDriver {
  /** Writes a file in the working tree, as the fixer would. */
  writeFile(path: string, content: string): Promise<void>;
  deleteFile(path: string): Promise<void>;
  /** How many commits the branch has that the default branch does not. */
  commitCount(branch: string): Promise<number>;
  /** The commit the remote branch points at, or undefined when the remote has no such branch. */
  remoteSha(branch: string): Promise<string | undefined>;
  /** As the fixer could: adds a filter to git's config. Returns the path of the changed file. */
  changeGitSetting(): Promise<string>;
  /** As the fixer could: creates a file that git ignores. */
  createIgnoredFile(path: string): Promise<void>;
  fileExists(path: string): Promise<boolean>;
}

export interface WorkspaceSetup {
  readonly defaultBranch: string;
  readonly files: Readonly<Record<string, string>>;
}

const APP = 'src/main/java/App.java';
const README = 'README.md';

export const WORKSPACE_SETUP: WorkspaceSetup = {
  defaultBranch: 'main',
  files: {
    [APP]: 'class App {\n  int count;\n}\n',
    [README]: '# Sample\n',
    '.gitignore': '*.log\n',
  },
};

const EDITED_APP = {
  path: APP,
  status: 'modified',
  kind: 'regular',
  linesAdded: 1,
  linesDeleted: 1,
  addedLines: ['  long count;'],
  removedLines: ['  int count;'],
  hunks: [{ oldStart: 2, oldCount: 1, newStart: 2, newCount: 1 }],
  binary: false,
};

const FIRST: FixTaskState = taskIn('FIXING');
const SECOND: FixTaskState = drive(taskIn('FIXING'), ['fix_failed', 'retry', 'start_fix']);

export function workspaceContract(
  name: string,
  create: (setup: WorkspaceSetup) => Promise<ContractSubject<Workspace, WorkspaceDriver>>,
  options: ContractOptions = {},
): void {
  describe(`${name} meets the Workspace contract`, options, () => {
    const subject = subjectPerTest(() => create(WORKSPACE_SETUP));

    async function commitEdit(task: FixTaskState, content: string): Promise<string> {
      const { port, driver } = subject();
      await port.prepareBranch(task);
      await driver.writeFile(APP, content);
      return port.commitFix(task, 'fix: add a private constructor');
    }

    describe('prepareBranch', () => {
      it('leaves a clean branch however often it runs', async () => {
        const { port } = subject();
        await port.prepareBranch(FIRST);
        await port.prepareBranch(FIRST);

        expect((await port.diffStats(FIRST)).files).toEqual([]);
      });

      it('discards uncommitted edits', async () => {
        const { port, driver } = subject();
        await port.prepareBranch(FIRST);
        await driver.writeFile(APP, 'broken\n');

        await port.prepareBranch(FIRST);

        expect((await port.diffStats(FIRST)).files).toEqual([]);
      });

      it('keeps the commit of the current attempt when a step is replayed', async () => {
        const { port, driver } = subject();
        const sha = await commitEdit(FIRST, 'class App {\n  long count;\n}\n');

        await port.prepareBranch(FIRST);

        expect(await driver.commitCount(FIRST.branch)).toBe(1);
        expect(await port.commitFix(FIRST, 'fix: again')).toBe(sha);
      });

      it('starts a new attempt from the default branch', async () => {
        const { port, driver } = subject();
        await commitEdit(FIRST, 'class App {\n  long count;\n}\n');

        await port.prepareBranch(SECOND);

        expect(await driver.commitCount(SECOND.branch)).toBe(0);
        expect((await port.diffStats(SECOND)).files).toEqual([]);
      });
    });

    describe('diffStats', () => {
      it('reports the added and removed lines of an edited file', async () => {
        const { port, driver } = subject();
        await port.prepareBranch(FIRST);
        await driver.writeFile(APP, 'class App {\n  long count;\n}\n');

        expect((await port.diffStats(FIRST)).files).toEqual([EDITED_APP]);
      });

      it('reports the lines of a new file and of a deleted file', async () => {
        const { port, driver } = subject();
        await port.prepareBranch(FIRST);
        await driver.writeFile('src/main/java/Util.java', 'class Util {}\n');
        await driver.deleteFile(README);

        const files = (await port.diffStats(FIRST)).files;

        expect(files.find((file) => file.path === 'src/main/java/Util.java')).toMatchObject({
          status: 'added',
          kind: 'regular',
          addedLines: ['class Util {}'],
          removedLines: [],
          hunks: [{ oldStart: 0, oldCount: 0, newStart: 1, newCount: 1 }],
        });
        expect(files.find((file) => file.path === README)).toMatchObject({
          status: 'deleted',
          kind: 'regular',
          addedLines: [],
          removedLines: ['# Sample'],
          hunks: [{ oldStart: 1, oldCount: 1, newStart: 0, newCount: 0 }],
        });
        expect(files).toHaveLength(2);
      });
    });

    describe('readFiles', () => {
      it('reads the files as diffStats checked them, and leaves out a missing one', async () => {
        const { port, driver } = subject();
        await port.prepareBranch(FIRST);
        await driver.writeFile(APP, 'class App {\n  long count;\n}\n');
        await port.diffStats(FIRST);

        const texts = await port.readFiles(FIRST, [APP, 'src/main/java/Missing.java']);

        expect([...texts]).toEqual([[APP, 'class App {\n  long count;\n}\n']]);
      });
    });

    describe('hidden changes', () => {
      it('puts back a git setting the fixer changed, and says which', async () => {
        const { port, driver } = subject();
        await port.prepareBranch(FIRST);
        await port.watchHiddenChanges(FIRST);
        const changed = await driver.changeGitSetting();

        const first = await port.undoHiddenChanges(FIRST);
        await port.watchHiddenChanges(FIRST);
        const second = await port.undoHiddenChanges(FIRST);

        expect(first).toEqual({ gitSettings: [changed], ignoredFiles: [] });
        expect(second).toEqual({ gitSettings: [], ignoredFiles: [] });
      });

      it('removes a new file that git ignores, and says which', async () => {
        const { port, driver } = subject();
        await port.prepareBranch(FIRST);
        await port.watchHiddenChanges(FIRST);
        await driver.createIgnoredFile('build.log');

        const hidden = await port.undoHiddenChanges(FIRST);

        expect(hidden).toEqual({ gitSettings: [], ignoredFiles: ['build.log'] });
        expect(await driver.fileExists('build.log')).toBe(false);
      });

      it('refuses to undo what it did not watch', async () => {
        const { port } = subject();
        await port.prepareBranch(FIRST);

        expect(await rejectionOf(port.undoHiddenChanges(FIRST))).toMatchObject({
          code: 'NOT_WATCHED',
        });
      });
    });

    describe('commitFix', () => {
      it('makes one commit when run twice for one attempt', async () => {
        const { port, driver } = subject();
        const sha = await commitEdit(FIRST, 'class App {\n  long count;\n}\n');

        expect(await port.commitFix(FIRST, 'fix: add a private constructor')).toBe(sha);
        expect(await driver.commitCount(FIRST.branch)).toBe(1);
        expect((await port.diffStats(FIRST)).files).toEqual([]);
      });

      it('refuses to commit when nothing changed', async () => {
        const { port } = subject();
        await port.prepareBranch(FIRST);

        expect(await rejectionOf(port.commitFix(FIRST, 'fix: nothing'))).toBeInstanceOf(
          PermanentError,
        );
      });
    });

    describe('attemptCommit', () => {
      it('finds the commit of the current attempt, its parent and its diff', async () => {
        const { port, driver } = subject();
        const sha = await commitEdit(FIRST, 'class App {\n  long count;\n}\n');

        expect(await port.attemptCommit(FIRST)).toEqual({
          sha,
          parent: await driver.remoteSha('main'),
          diff: { files: [EDITED_APP] },
        });
      });

      it('finds nothing before the attempt commits, or for a later attempt', async () => {
        const { port } = subject();
        await port.prepareBranch(FIRST);

        expect(await port.attemptCommit(FIRST)).toBeUndefined();

        await commitEdit(FIRST, 'class App {\n  long count;\n}\n');

        expect(await port.attemptCommit(SECOND)).toBeUndefined();
      });
    });

    describe('recordedFix', () => {
      it('gives what a commit changed and the text of its test files, on any branch', async () => {
        const { port, driver } = subject();
        await port.prepareBranch(FIRST);
        await driver.writeFile(APP, 'class App {\n  long count;\n}\n');
        await driver.writeFile('src/test/java/AppTest.java', 'class AppTest {}\n');
        const sha = await port.commitFix(FIRST, 'fix: count further');
        await port.prepareBranch(SECOND);

        const fix = await port.recordedFix(sha);

        expect(fix?.diff.files.map(({ path }) => path)).toEqual([
          APP,
          'src/test/java/AppTest.java',
        ]);
        expect([...(fix?.testFileTexts ?? [])]).toEqual([
          ['src/test/java/AppTest.java', 'class AppTest {}\n'],
        ]);
      });

      it('gives nothing for a commit the clone does not hold', async () => {
        expect(await subject().port.recordedFix('d'.repeat(40))).toBeUndefined();
      });
    });

    describe('reset', () => {
      it('discards every uncommitted change', async () => {
        const { port, driver } = subject();
        await port.prepareBranch(FIRST);
        await driver.writeFile(APP, 'broken\n');
        await driver.writeFile('src/main/java/Extra.java', 'class Extra {}\n');

        await port.reset(FIRST);

        expect((await port.diffStats(FIRST)).files).toEqual([]);
      });
    });

    describe('publishedBranches', () => {
      it('lists a crew branch only once it is pushed, and never the default branch', async () => {
        const { port } = subject();
        const atFirst = await port.publishedBranches();
        await commitEdit(FIRST, 'class App {\n  long count;\n}\n');
        const committed = await port.publishedBranches();
        await port.publish(FIRST);

        expect([atFirst, committed]).toEqual([[], []]);
        expect(await port.publishedBranches()).toEqual([FIRST.branch]);
      });
    });

    describe('publish', () => {
      it.each(['main', 'MAIN', 'refs/heads/main', 'origin/main', 'feature/AX-1'])(
        'refuses to push %j',
        async (branch) => {
          const { port, driver } = subject();
          const before = await driver.remoteSha('main');

          const error = await rejectionOf(port.publish({ ...FIRST, branch }));

          expect(error).toBeInstanceOf(ProtectedBranchError);
          expect(await driver.remoteSha('main')).toBe(before);
        },
      );

      it('pushes once when run twice', async () => {
        const { port, driver } = subject();
        const sha = await commitEdit(FIRST, 'class App {\n  long count;\n}\n');

        expect(await port.publish(FIRST)).toEqual({ sha, pushed: true });
        expect(await port.publish(FIRST)).toEqual({ sha, pushed: false });
        expect(await driver.remoteSha(FIRST.branch)).toBe(sha);
      });

      it('replaces the last attempt on the remote', async () => {
        const { port, driver } = subject();
        await commitEdit(FIRST, 'class App {\n  long count;\n}\n');
        await port.publish(FIRST);

        const sha = await commitEdit(SECOND, 'class App {\n  short count;\n}\n');

        expect(await port.publish(SECOND)).toEqual({ sha, pushed: true });
        expect(await driver.remoteSha(SECOND.branch)).toBe(sha);
      });
    });
  });
}
