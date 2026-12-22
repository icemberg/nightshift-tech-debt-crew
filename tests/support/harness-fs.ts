import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { compareCodeUnits } from '../../src/infrastructure/compare-code-units.ts';

// File access for the test harness. It touches only temp folders it creates and the fixtures
// folder, so its paths are variables by design; that is why the fs lint rule is relaxed per call.

/** A new, empty folder under the OS temp folder (not the workspace drive). */
export function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `nightshift-${prefix}-`));
}

export function readText(path: string): string {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- harness path, see top of file
  return readFileSync(path, 'utf8');
}

/** The text of a UTF-16 file, without its byte order mark. */
export function readUtf16(path: string): string {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- harness path, see top of file
  return readFileSync(path, 'utf16le').replace(/^\uFEFF/, '');
}

/** Writes the file, creating its parent folders. */
export function writeText(path: string, content: string): void {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- harness path, see top of file
  mkdirSync(dirname(path), { recursive: true });
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- harness path, see top of file
  writeFileSync(path, content, 'utf8');
}

export function appendText(path: string, content: string): void {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- harness path, see top of file
  mkdirSync(dirname(path), { recursive: true });
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- harness path, see top of file
  appendFileSync(path, content, 'utf8');
}

export function fileExists(path: string): boolean {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- harness path, see top of file
  return existsSync(path);
}

export function removeFile(path: string): void {
  rmSync(path, { force: true });
}

export function removeTree(path: string): void {
  rmSync(path, { recursive: true, force: true, maxRetries: 3 });
}

export function makeExecutable(path: string): void {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- harness path, see top of file
  chmodSync(path, 0o755);
}

/**
 * The canonical path: links resolved and, on Windows, 8.3 short names expanded. A child process
 * reports its working folder exactly as it was given, so compare recorded folders through this.
 */
export function realPath(path: string): string {
  return realpathSync.native(path);
}

/** Makes `link` point at the folder `target`: a junction on Windows (no admin rights needed). */
export function makeDirLink(target: string, link: string): void {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- harness path, see top of file
  symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
}

/** The text of every TypeScript file in `dir` and the folders below it. */
export function readSourcesUnder(dir: string): readonly string[] {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- harness path, see top of file
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.ts'))
    .map((path) => readText(join(dir, path)));
}

/** The names of the plain files directly in `dir`, sorted. */
export function listFileNames(dir: string): readonly string[] {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- harness path, see top of file
  const entries = readdirSync(dir, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort(compareCodeUnits);
}
