import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  readGitSettings,
  restoreGitSettings,
} from '../../../src/infrastructure/git/git-settings.ts';
import {
  fileExists,
  makeDirLink,
  readText,
  removeTree,
  writeText,
} from '../../support/harness-fs.ts';
import { TempFolders } from '../../support/temp-folders.ts';

const CONFIG = '[core]\n\tbare = false\n';

describe('the settings of git', () => {
  const folders = new TempFolders();

  afterEach(() => {
    folders.removeAll();
  });

  /** A repository folder, and one beside it that nothing may touch. */
  function aRepo(): { repo: string; outside: string } {
    const root = folders.create('settings');
    const repo = join(root, 'repo');
    const outside = join(root, 'outside');
    writeText(join(repo, '.git', 'config'), CONFIG);
    writeText(join(repo, '.git', 'info', 'exclude'), '*.log\n');
    writeText(join(repo, 'docs', '.gitattributes'), '*.png binary\n');
    writeText(join(outside, 'precious.txt'), 'yours\n');
    return { repo, outside };
  }

  it('are left alone when nothing changed', async () => {
    const { repo } = aRepo();

    expect(await restoreGitSettings(repo, await readGitSettings(repo))).toEqual([]);
  });

  it('come back after they were changed, deleted or added to', async () => {
    const { repo } = aRepo();
    const before = await readGitSettings(repo);
    writeText(join(repo, '.git', 'config'), '[filter "x"]\n');
    writeText(join(repo, '.git', 'info', 'attributes'), '* filter=x\n');
    writeText(join(repo, 'src', '.gitattributes'), '* filter=x\n');
    removeTree(join(repo, 'docs'));

    expect(await restoreGitSettings(repo, before)).toEqual([
      '.git/config',
      '.git/info/attributes',
      'docs/.gitattributes',
      'src/.gitattributes',
    ]);

    expect(readText(join(repo, '.git', 'config'))).toBe(CONFIG);
    expect(readText(join(repo, 'docs', '.gitattributes'))).toBe('*.png binary\n');
    expect(await readGitSettings(repo)).toEqual(before);
  });

  it('come back when a file took the place of their folder', async () => {
    const { repo } = aRepo();
    const before = await readGitSettings(repo);
    removeTree(join(repo, '.git', 'info'));
    writeText(join(repo, '.git', 'info'), 'a file');

    expect(await restoreGitSettings(repo, before)).toEqual(['.git/info', '.git/info/exclude']);

    expect(readText(join(repo, '.git', 'info', 'exclude'))).toBe('*.log\n');
  });

  it('come back when a link took the place of their folder, and what it points at stays', async () => {
    const { repo, outside } = aRepo();
    const before = await readGitSettings(repo);
    removeTree(join(repo, '.git', 'info'));
    makeDirLink(outside, join(repo, '.git', 'info'));

    expect(await restoreGitSettings(repo, before)).toEqual(['.git/info', '.git/info/exclude']);

    expect(readText(join(outside, 'precious.txt'))).toBe('yours\n');
    expect(fileExists(join(outside, 'exclude'))).toBe(false);
    expect(readText(join(repo, '.git', 'info', 'exclude'))).toBe('*.log\n');
    expect(await readGitSettings(repo)).toEqual(before);
  });

  it('notice a link even when the folder had no files before', async () => {
    const { repo, outside } = aRepo();
    removeTree(join(repo, '.git', 'info'));
    const before = await readGitSettings(repo);
    makeDirLink(outside, join(repo, '.git', 'info'));

    expect(await restoreGitSettings(repo, before)).toEqual(['.git/info']);

    expect(fileExists(join(repo, '.git', 'info'))).toBe(false);
    expect(readText(join(outside, 'precious.txt'))).toBe('yours\n');
  });
});
