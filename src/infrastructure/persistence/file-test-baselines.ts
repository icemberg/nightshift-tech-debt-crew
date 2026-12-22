import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { z } from 'zod';

import { PermanentError } from '../../domain/errors.ts';
import { isFullCommitId } from '../../domain/policies/commit-id.ts';
import type { Clock } from '../../domain/ports/clock.ts';
import type { TestBaselines } from '../../domain/ports/test-baselines.ts';
import type { TestCounts } from '../../domain/ports/test-runner.ts';
import { parseJson } from '../json/parse-json.ts';
import { systemErrorCode } from '../system-error.ts';
import { writeFileAtomically } from './atomic-file.ts';

const countsSchema = z.strictObject({
  tests: z.int().nonnegative(),
  skipped: z.int().nonnegative(),
});

/** One JSON file per commit, `<sha>.json`, in a folder that lasts across nights. */
export class FileTestBaselines implements TestBaselines {
  readonly #folder: string;
  readonly #clock: Clock;

  public constructor(folder: string, clock: Clock) {
    this.#folder = folder;
    this.#clock = clock;
  }

  public async get(commit: string): Promise<TestCounts | undefined> {
    const path = this.#pathOf(commit);
    let text: string;
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- our own folder and a checked commit id
      text = await readFile(path, 'utf8');
    } catch (error) {
      if (systemErrorCode(error) === 'ENOENT') {
        return undefined;
      }
      throw new PermanentError('BASELINE_UNREADABLE', `Cannot read ${path}`, { cause: error });
    }
    const parsed = parseJson(text, countsSchema);
    if (!parsed.ok) {
      throw new PermanentError('BASELINE_UNREADABLE', `${path} is not valid: ${parsed.problem}`);
    }
    return Object.freeze(parsed.value);
  }

  public async save(commit: string, counts: TestCounts): Promise<void> {
    const { tests, skipped } = counts;
    const text = `${JSON.stringify({ tests, skipped }, null, 2)}\n`;
    await writeFileAtomically(this.#pathOf(commit), text, this.#clock);
  }

  #pathOf(commit: string): string {
    // It becomes a file name, so nothing else may pass.
    if (!isFullCommitId(commit)) {
      throw new PermanentError('INVALID_COMMIT', `Not a full commit id: ${JSON.stringify(commit)}`);
    }
    return join(this.#folder, `${commit}.json`);
  }
}
