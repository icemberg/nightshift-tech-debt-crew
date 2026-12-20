import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

import { SqliteDurableRunStore } from '@future-agi/omega-core';

import { PermanentError } from '../domain/errors.ts';

/**
 * Opens the night's store of agent runs. It is not encrypted: it holds issue texts, briefs and model
 * replies, and no secret.
 *
 * @throws PermanentError RUN_STORE_FAILED when the file cannot be opened.
 */
export async function openRunStore(path: string): Promise<SqliteDurableRunStore> {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path comes from our own config
    await mkdir(dirname(path), { recursive: true });
    return await SqliteDurableRunStore.open(path);
  } catch (cause) {
    const context = { path };
    throw new PermanentError('RUN_STORE_FAILED', `The run store ${path} cannot be opened`, {
      cause,
      context,
    });
  }
}
