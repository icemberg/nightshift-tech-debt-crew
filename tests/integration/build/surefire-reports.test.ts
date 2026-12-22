import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { readSurefireCounts } from '../../../src/infrastructure/build/surefire-reports.ts';
import { writeText } from '../../support/harness-fs.ts';
import { TempFolders } from '../../support/temp-folders.ts';

describe('readSurefireCounts', () => {
  const folders = new TempFolders();

  afterEach(() => {
    folders.removeAll();
  });

  it('stays fast on hostile reports, which the code under test could write', async () => {
    const folder = folders.create('reports');
    const suite = '<testsuite name="AppTest" tests="3" errors="0" skipped="1">';
    writeText(join(folder, 'TEST-AppTest.xml'), `<?xml version="1.0"?>\n${suite}</testsuite>`);
    for (let n = 0; n < 20; n += 1) {
      writeText(join(folder, `TEST-Hostile${String(n)}.xml`), '<testsuite '.repeat(6_000));
    }
    const started = performance.now();

    expect(await readSurefireCounts(folder)).toEqual({ tests: 3, skipped: 1 });
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
