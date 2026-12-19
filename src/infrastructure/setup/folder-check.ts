import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { PermanentError } from '../../domain/errors.ts';
import { systemErrorCode } from '../system-error.ts';
import type { SetupCheck } from './setup-check.ts';

/** The folder exists or can be made, and takes new folders and files. Leaves nothing in it. */
export function writableFolderCheck(name: string, path: string): SetupCheck {
  return {
    name,
    run: async () => {
      try {
        await writeProbe(path);
      } catch (error) {
        const reason = systemErrorCode(error) ?? 'unknown reason';
        throw new PermanentError('FOLDER_NOT_WRITABLE', `Cannot write to ${path} (${reason})`, {
          cause: error,
          context: { path },
        });
      }
      return `${path} is writable`;
    },
  };
}

async function writeProbe(path: string): Promise<void> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path comes from our own config
  await mkdir(path, { recursive: true });
  const probe = await mkdtemp(join(path, '.doctor-'));
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a fixed name in our own new folder
    await writeFile(join(probe, 'probe'), 'probe');
  } finally {
    await rm(probe, { recursive: true, force: true, maxRetries: 3 });
  }
}
