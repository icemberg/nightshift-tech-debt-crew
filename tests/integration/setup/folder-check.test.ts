import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { writableFolderCheck } from '../../../src/infrastructure/setup/folder-check.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import { writeText } from '../../support/harness-fs.ts';
import { TempFolders } from '../../support/temp-folders.ts';

describe('writableFolderCheck', () => {
  const folders = new TempFolders();

  afterEach(() => {
    folders.removeAll();
  });

  it('makes a missing folder and leaves it empty', async () => {
    const path = join(folders.create('state'), 'a', 'b');

    expect(await writableFolderCheck('task ledger', path).run()).toBe(`${path} is writable`);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a temp folder of this test
    expect(readdirSync(path)).toEqual([]);
  });

  it('fails for a place where no folder can be', async () => {
    const file = join(folders.create('state'), 'file.txt');
    writeText(file, 'x');
    const path = join(file, 'runs');

    const error = await rejectionOf(writableFolderCheck('run logs', path).run());

    expect(error).toMatchObject({ code: 'FOLDER_NOT_WRITABLE', context: { path } });
    expect((error as Error).message).toMatch(/^Cannot write to .* \(E[A-Z]+\)$/);
  });
});
