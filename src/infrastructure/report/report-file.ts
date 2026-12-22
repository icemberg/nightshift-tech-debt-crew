import { readFile } from 'node:fs/promises';

import { PermanentError } from '../../domain/errors.ts';
import type { Clock } from '../../domain/ports/clock.ts';
import type { PublishOutcome } from '../../domain/ports/report-publisher.ts';
import { writeFileAtomically } from '../persistence/atomic-file.ts';
import { systemErrorCode } from '../system-error.ts';

/**
 * Writes a report file, unless it says the same already. A changed report, after a second shift in the same
 * night, replaces the old one.
 *
 * @throws PermanentError REPORT_WRITE_FAILED when the file cannot be read or written.
 */
export async function writeReportFile(
  path: string,
  text: string,
  clock: Clock,
): Promise<PublishOutcome> {
  try {
    if ((await textOf(path)) === text) {
      return 'ALREADY_SENT';
    }
    await writeFileAtomically(path, text, clock);
    return 'SENT';
  } catch (cause) {
    throw new PermanentError('REPORT_WRITE_FAILED', `The report ${path} cannot be written`, {
      cause,
      context: { path },
    });
  }
}

async function textOf(path: string): Promise<string | undefined> {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path comes from our own config
    return await readFile(path, 'utf8');
  } catch (error) {
    if (systemErrorCode(error) === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
}
