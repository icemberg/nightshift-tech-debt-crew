import { lstat, mkdir, readdir, readFile, readlink, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';

import { compareCodeUnits } from '../compare-code-units.ts';

/**
 * The files that tell git what to run and what to see, by their path in the repository with `/`: its
 * config, `.git/info` (excludes, attributes) and every `.gitattributes`. A filter named in them runs on
 * the next `git add` or checkout, so the fixer must not change them. A symlink counts by its target.
 */
export type GitSettings = ReadonlyMap<string, Buffer>;

const GIT_DIR = '.git';
const INFO_DIR = '.git/info';
// The folder is in the list for when it is no folder: a link or a file there is a change of its own.
const GIT_FILES = ['.git/config', '.git/config.worktree', INFO_DIR];
const ATTRIBUTES = '.gitattributes';
const SYMLINK_MARK = '\0symlink\0';

/* eslint-disable security/detect-non-literal-fs-filename -- every path is inside the target repository */

export async function readGitSettings(repoPath: string): Promise<GitSettings> {
  const paths = [
    ...GIT_FILES,
    // Never through a link: what lies behind it is not the repository's, and must not be restored or removed.
    ...((await isRealFolder(join(repoPath, INFO_DIR)))
      ? await filesUnder(repoPath, INFO_DIR, () => true)
      : []),
    ...(await filesUnder(repoPath, '', (name) => name === ATTRIBUTES)),
  ];
  const settings = new Map<string, Buffer>();
  for (const path of paths) {
    const content = await contentOf(join(repoPath, path));
    if (content !== undefined) {
      settings.set(path, content);
    }
  }
  return settings;
}

/** Puts every settings file back as `before` had it, and returns the paths that had changed. */
export async function restoreGitSettings(
  repoPath: string,
  before: GitSettings,
): Promise<readonly string[]> {
  const now = await readGitSettings(repoPath);
  const changed = [...new Set([...before.keys(), ...now.keys()])]
    .filter((path) => !isSame(before.get(path), now.get(path)))
    .sort(compareCodeUnits);
  for (const path of changed) {
    await restore(repoPath, path, before.get(path));
  }
  return changed;
}

async function restore(repoPath: string, path: string, content: Buffer | undefined): Promise<void> {
  const full = join(repoPath, path);
  if (content !== undefined) {
    await ensureRealFolder(repoPath, dirname(path));
  }
  // Removes a symlink itself, never what it points at. One that was there before comes back with the reset.
  await rm(full, { force: true, recursive: true });
  if (content !== undefined && !content.toString('utf8').startsWith(SYMLINK_MARK)) {
    await writeFile(full, content, { flag: 'wx' });
  }
}

/** Makes each folder of the path a real folder, so that no change can follow a link out of the repository. */
async function ensureRealFolder(repoPath: string, folder: string): Promise<void> {
  let current = repoPath;
  for (const part of folder.split('/').filter((name) => name !== '.' && name !== '')) {
    current = join(current, part);
    if (!(await isRealFolder(current))) {
      await rm(current, { force: true });
      await mkdir(current);
    }
  }
}

async function isRealFolder(path: string): Promise<boolean> {
  const stats = await lstat(path).catch(() => undefined);
  return stats?.isDirectory() === true;
}

/**
 * The files under `folder` (relative, `/`-separated) whose name passes. It enters no symlinked folder, and no
 * `.git` folder below the one it starts in.
 */
async function filesUnder(
  repoPath: string,
  folder: string,
  wanted: (name: string) => boolean,
): Promise<readonly string[]> {
  const found: string[] = [];
  const pending = [join(repoPath, folder)];
  for (let current = pending.pop(); current !== undefined; current = pending.pop()) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) {
        pending.push(...(entry.name === GIT_DIR ? [] : [path]));
      } else if (wanted(entry.name)) {
        found.push(relative(repoPath, path).replaceAll('\\', '/'));
      }
    }
  }
  return found;
}

async function contentOf(path: string): Promise<Buffer | undefined> {
  const stats = await lstat(path).catch(() => undefined);
  if (stats === undefined || stats.isDirectory()) {
    return undefined;
  }
  if (stats.isSymbolicLink()) {
    return Buffer.from(`${SYMLINK_MARK}${await readlink(path)}`, 'utf8');
  }
  return readFile(path);
}

/* eslint-enable security/detect-non-literal-fs-filename */

function isSame(left: Buffer | undefined, right: Buffer | undefined): boolean {
  return left === undefined || right === undefined ? left === right : left.equals(right);
}
