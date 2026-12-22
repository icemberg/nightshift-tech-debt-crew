import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';

import { PermanentError } from '../../domain/errors.ts';

const TRY_EVERY_MS = 50;
const MAX_TRIES = 600;
const SQLITE_BUSY = 5;

/**
 * Runs `work` while no other process on this machine is in the section of the same file. SQLite holds the lock
 * of the operating system for it, which ends with the process, so a crash in here blocks nobody. Nothing is
 * ever stored in the file.
 *
 * @throws PermanentError SHIFT_LOCK_BUSY when the others do not leave it within 30 s.
 */
export async function inExclusiveSection<T>(path: string, work: () => Promise<T>): Promise<T> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path comes from our own config
  await mkdir(dirname(path), { recursive: true });
  const database = new DatabaseSync(path);
  try {
    await enter(database, path);
    return await work();
  } finally {
    database.close();
  }
}

/** Asks again and again instead of letting SQLite wait, which would stop this whole process. */
async function enter(database: DatabaseSync, path: string): Promise<void> {
  for (let tries = 1; ; tries += 1) {
    try {
      database.exec('BEGIN EXCLUSIVE');
      return;
    } catch (error) {
      if (!isBusy(error)) {
        throw error;
      }
      if (tries >= MAX_TRIES) {
        const message = `Another process holds ${path} for too long`;
        throw new PermanentError('SHIFT_LOCK_BUSY', message, { cause: error, context: { path } });
      }
    }
    await delay(TRY_EVERY_MS);
  }
}

function isBusy(error: unknown): boolean {
  return error instanceof Error && 'errcode' in error && error.errcode === SQLITE_BUSY;
}
