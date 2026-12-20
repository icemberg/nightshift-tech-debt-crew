import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Runs `use` with the path of a new temp folder only this user can read, and removes it afterwards,
 * even when `use` fails.
 */
export async function withTempFolder<T>(use: (folder: string) => Promise<T>): Promise<T> {
  const folder = await mkdtemp(join(tmpdir(), 'nightshift-'));
  try {
    return await use(folder);
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 3 });
  }
}

/**
 * Runs `use` with the path of a file that holds `content`, in a temp folder of its own. Text goes to a
 * tool this way because a command line has a length limit, is visible to other processes and may be
 * read by cmd.exe.
 */
export function withTempFile<T>(
  name: string,
  content: string,
  use: (path: string) => Promise<T>,
): Promise<T> {
  return withTempFolder(async (folder) => {
    const path = join(folder, name);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a fixed name in our own new temp folder
    await writeFile(path, content, { encoding: 'utf8', mode: 0o600 });
    return use(path);
  });
}
