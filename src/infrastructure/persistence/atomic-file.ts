import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import type { Clock } from '../../domain/ports/clock.ts';
import { systemErrorCode } from '../system-error.ts';

const LOCKED_CODES: ReadonlySet<string | undefined> = new Set(['EPERM', 'EACCES', 'EBUSY']);
const MAX_LOCKED_TRIES = 5;
const LOCKED_DELAY_MS = 100;

/**
 * Replaces a file so that a crash leaves the old text or the new one, never a mix: the text goes to
 * `<path>.tmp` in the same folder, is flushed to disk, and then takes the file's name. `mode` says who may
 * read it on Linux.
 */
export async function writeFileAtomically(
  path: string,
  text: string,
  clock: Clock,
  mode = 0o666,
): Promise<void> {
  const temporary = `${path}.tmp`;
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path comes from our own config
  await mkdir(dirname(path), { recursive: true });
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path comes from our own config
  await writeFile(temporary, text, { encoding: 'utf8', flush: true, mode });
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path comes from our own config
  await retryWhileLocked(clock, () => rename(temporary, path));
}

/**
 * Windows refuses to replace a file that another program has open (an editor, a virus scanner), and
 * such locks are short. Tries 5 times over about a second, then throws the last error.
 */
export async function retryWhileLocked(clock: Clock, action: () => Promise<void>): Promise<void> {
  for (let tryNumber = 1; ; tryNumber += 1) {
    try {
      await action();
      return;
    } catch (error) {
      if (!LOCKED_CODES.has(systemErrorCode(error)) || tryNumber >= MAX_LOCKED_TRIES) {
        throw error;
      }
      await clock.wait(LOCKED_DELAY_MS * tryNumber);
    }
  }
}
