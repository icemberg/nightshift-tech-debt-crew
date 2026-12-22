import { open, readdir } from 'node:fs/promises';
import { join } from 'node:path';

import type { TestCounts } from '../../domain/ports/test-runner.ts';
import { systemErrorCode } from '../system-error.ts';

const REPORT_FILE = /^TEST-.+\.xml$/;
// XML allows no `<` in a tag. Without it here, a report full of unfinished tags would take very long to read.
const SUITE = /<testsuite\b[^<>]*>/;
const TESTS = /\stests="(\d+)"/;
const SKIPPED = /\sskipped="(\d+)"/;
// The suite's own tag comes first; what the tests printed comes after it and is never read.
const HEAD_BYTES = 64 * 1024;

/**
 * How many tests the surefire reports in `folder` count, and how many of them were skipped. A folder that
 * does not exist, as after a run that ran no test, counts zero.
 */
export async function readSurefireCounts(folder: string): Promise<TestCounts> {
  let tests = 0;
  let skipped = 0;
  for (const name of await reportNames(folder)) {
    const suite = SUITE.exec(await headOf(join(folder, name)))?.[0] ?? '';
    tests += Number(TESTS.exec(suite)?.[1] ?? '0');
    skipped += Number(SKIPPED.exec(suite)?.[1] ?? '0');
  }
  return Object.freeze({ tests, skipped });
}

async function reportNames(folder: string): Promise<readonly string[]> {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a folder of our own test run
    const entries = await readdir(folder, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && REPORT_FILE.test(entry.name))
      .map((entry) => entry.name);
  } catch (error) {
    if (systemErrorCode(error) === 'ENOENT') {
      return [];
    }
    throw error;
  }
}

async function headOf(path: string): Promise<string> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- a report in a folder of our own test run
  const file = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await file.read(buffer, 0, HEAD_BYTES, 0);
    return buffer.subarray(0, bytesRead).toString('utf8');
  } finally {
    await file.close();
  }
}
