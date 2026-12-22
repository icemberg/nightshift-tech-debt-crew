import { fileURLToPath } from 'node:url';

import type { FixTask } from '../../src/domain/model/fix-task.ts';
import type { DiffStats } from '../../src/domain/policies/fix-limits.ts';
import { parseLedger } from '../../src/infrastructure/persistence/ledger-format.ts';
import { readText } from './harness-fs.ts';

// The real night of 2026-12-21: its ledger, and the diff of each of its 40 pull requests by issue key.

const FOLDER = new URL('./fixtures/night-2026-12-21/', import.meta.url);

function textOf(name: string): string {
  return readText(fileURLToPath(new URL(name, FOLDER)));
}

export function nightTasks(): readonly FixTask[] {
  const ledger = parseLedger(textOf('ledger.json'));
  if (!ledger.ok) {
    throw new Error(`The ledger fixture cannot be read: ${ledger.problem}`);
  }
  return ledger.value;
}

export function nightFixes(): ReadonlyMap<string, DiffStats> {
  return new Map(Object.entries(JSON.parse(textOf('fixes.json')) as Record<string, DiffStats>));
}

/** The task of a pull request of that night, and what it changed. */
export function nightPullRequest(pr: number): { readonly task: FixTask; readonly diff: DiffStats } {
  const task = nightTasks().find(({ pullRequestNumber }) => pullRequestNumber === pr);
  const diff = nightFixes().get(task?.key ?? '');
  if (task === undefined || diff === undefined) {
    throw new Error(`No pull request #${String(pr)} in the fixture`);
  }
  return { task, diff };
}
