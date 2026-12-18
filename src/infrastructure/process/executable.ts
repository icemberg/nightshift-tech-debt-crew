import { access, constants, stat } from 'node:fs/promises';
import { basename, delimiter, extname, isAbsolute, join } from 'node:path';

import { PermanentError } from '../../domain/errors.ts';

/** What Windows can start, in the order it prefers them. Scripts such as `.ps1` are left out. */
const WINDOWS_EXTENSIONS = ['.com', '.exe', '.bat', '.cmd'];

/**
 * The absolute path of a program, looked up only in the absolute folders of `searchPath`. The working
 * folder is never searched, not even through a `.` entry: it is the target repository, and a `gh.exe`
 * planted there must not run. An absolute `command` is used as it is.
 *
 * @throws PermanentError BINARY_NOT_FOUND when there is no such program.
 */
export async function resolveExecutable(command: string, searchPath: string): Promise<string> {
  for (const candidate of candidates(command, searchPath)) {
    if (await isRunnable(candidate)) {
      return candidate;
    }
  }
  throw new PermanentError('BINARY_NOT_FOUND', `${command} was not found in any PATH folder`, {
    context: { command },
  });
}

function candidates(command: string, searchPath: string): readonly string[] {
  if (isAbsolute(command)) {
    return withExtensions(command);
  }
  if (command === '' || basename(command) !== command) {
    return [];
  }
  return searchPath
    .split(delimiter)
    .map((folder) => folder.replaceAll('"', ''))
    .filter((folder) => isAbsolute(folder))
    .flatMap((folder) => withExtensions(join(folder, command)));
}

function withExtensions(path: string): readonly string[] {
  const needsExtension =
    process.platform === 'win32' && !WINDOWS_EXTENSIONS.includes(extname(path).toLowerCase());
  return needsExtension ? WINDOWS_EXTENSIONS.map((extension) => `${path}${extension}`) : [path];
}

async function isRunnable(path: string): Promise<boolean> {
  try {
    // Windows has no execute permission, so there this only checks that the file can be reached.
    await access(path, constants.X_OK);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a PATH folder plus a fixed program name
    return (await stat(path)).isFile();
  } catch {
    // Missing or unreadable: not this one. resolveExecutable reports it when no candidate is left.
    return false;
  }
}
