import { readFile } from 'node:fs/promises';

import { z } from 'zod';

import { PermanentError } from '../../domain/errors.ts';
import { parseJson } from '../json/parse-json.ts';
import { systemErrorCode } from '../system-error.ts';
import { CHANNEL_PATH } from './lock-channel.ts';

const lockRecordSchema = z.strictObject({
  version: z.literal(1),
  pid: z.int().positive(),
  /** Only who can read this file knows it, and it is new for each shift. */
  token: z.string().regex(/^[0-9a-f]{64}$/),
  channel: z.string().regex(CHANNEL_PATH),
  night: z.string(),
  since: z.string(),
  fixerRuns: z.array(z.string()).readonly(),
  containers: z.array(z.string()).readonly(),
});

/** What the lock file says about the shift that holds it, or held it when it crashed. */
export type LockRecord = z.infer<typeof lockRecordSchema>;

/**
 * The lock file, or undefined when there is none.
 *
 * @throws PermanentError SHIFT_LOCK_CORRUPT when it cannot be read or understood. It may still belong to a
 *   running shift, so nobody takes it.
 */
export async function readLockRecord(path: string): Promise<LockRecord | undefined> {
  let text: string;
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path comes from our own config
    text = await readFile(path, 'utf8');
  } catch (error) {
    if (systemErrorCode(error) === 'ENOENT') {
      return undefined;
    }
    throw corrupt(path, 'it cannot be read', error);
  }
  const parsed = parseJson(text, lockRecordSchema);
  if (!parsed.ok) {
    throw corrupt(path, parsed.problem);
  }
  return parsed.value;
}

function corrupt(path: string, problem: string, cause?: unknown): PermanentError {
  const message = `The lock file ${path} is no use: ${problem}. When you are sure that no shift runs, delete it`;
  return new PermanentError('SHIFT_LOCK_CORRUPT', message, { cause, context: { path } });
}
