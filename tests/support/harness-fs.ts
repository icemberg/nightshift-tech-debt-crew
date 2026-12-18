import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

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

/** The canonical path, as a child process reports its working folder. */
export function realPath(path: string): string {
  return realpathSync.native(path);
}
