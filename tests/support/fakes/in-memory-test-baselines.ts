import { PermanentError } from '../../../src/domain/errors.ts';
import { isFullCommitId } from '../../../src/domain/policies/commit-id.ts';
import type { TestBaselines } from '../../../src/domain/ports/test-baselines.ts';
import type { TestCounts } from '../../../src/domain/ports/test-runner.ts';
import { settle } from './settle.ts';

/** Baselines in a map, checked like the files of FileTestBaselines. */
export class InMemoryTestBaselines implements TestBaselines {
  private readonly saved: Map<string, TestCounts>;

  /** Starts with the counts of these commits, as after an earlier night. */
  public constructor(known: Readonly<Record<string, TestCounts>> = {}) {
    this.saved = new Map(Object.entries(known));
  }

  public get(commit: string): Promise<TestCounts | undefined> {
    return settle(() => this.saved.get(checked(commit)));
  }

  public save(commit: string, counts: TestCounts): Promise<void> {
    return settle(() => {
      this.saved.set(
        checked(commit),
        Object.freeze({ tests: counts.tests, skipped: counts.skipped }),
      );
    });
  }
}

function checked(commit: string): string {
  if (!isFullCommitId(commit)) {
    throw new PermanentError('INVALID_COMMIT', `Not a full commit id: ${JSON.stringify(commit)}`);
  }
  return commit;
}
