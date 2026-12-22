import type { CodeFixer, FixOutcome, FixRequest } from '../../../src/domain/ports/code-fixer.ts';
import type { FakeWorkspace } from './fake-workspace.ts';
import { settle } from './settle.ts';

/** One scripted run of the fixer. */
export interface ScriptedFix {
  readonly outcome?: FixOutcome;
  /** Edits to the workspace's working tree: a string writes the file, null deletes it. */
  readonly edits?: Readonly<Record<string, string | null>>;
  /** Rejects with this error instead of returning an outcome. */
  readonly error?: Error;
  /** Git settings it changes, which no diff shows. */
  readonly gitSettings?: readonly string[];
  /** Files it creates that git ignores, which no diff shows. */
  readonly ignoredFiles?: readonly string[];
}

const COMPLETED: FixOutcome = Object.freeze({ status: 'COMPLETED', summary: 'Fixed the issue.' });

/** Plays scripted fixes in order and records every request; an unscripted call rejects. */
export class FakeCodeFixer implements CodeFixer {
  private readonly script: ScriptedFix[] = [];
  private readonly received: FixRequest[] = [];
  private readonly workspace: FakeWorkspace | undefined;

  public constructor(workspace?: FakeWorkspace) {
    this.workspace = workspace;
  }

  public fix(request: FixRequest): Promise<FixOutcome> {
    return settle(() => {
      this.received.push(request);
      const next = this.script.shift();
      if (next === undefined) {
        throw new Error('FakeCodeFixer was called with no scripted fix left');
      }
      next.gitSettings?.forEach((path) => this.workspace?.changeGitSetting(path));
      next.ignoredFiles?.forEach((path) => this.workspace?.createIgnoredFile(path));
      if (next.error !== undefined) {
        throw next.error;
      }
      this.workspace?.edit(next.edits ?? {});
      return next.outcome ?? COMPLETED;
    });
  }

  public willRun(...fixes: ScriptedFix[]): void {
    this.script.push(...fixes);
  }

  public requests(): readonly FixRequest[] {
    return [...this.received];
  }
}
