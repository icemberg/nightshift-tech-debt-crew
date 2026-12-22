import type * as FsPromises from 'node:fs/promises';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { GitSettingsNote } from '../../../src/infrastructure/git/git-settings-note.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import { FixedClock } from '../../support/fakes/fixed-clock.ts';

// No system gives all of these codes for the same path, so the answer of the disk is scripted here.

const { readFile } = vi.hoisted(() => ({ readFile: vi.fn<() => Promise<string>>() }));

vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof FsPromises>()),
  readFile,
}));

describe('GitSettingsNote, when its file cannot be read', () => {
  const note = new GitSettingsNote('state/git-settings.json', 'repo', new FixedClock());

  beforeEach(() => {
    readFile.mockReset();
  });

  const answerWith = (code: string): void => {
    readFile.mockRejectedValue(Object.assign(new Error(code), { code }));
  };

  it.each([
    ['ENOENT', 'the file is missing'],
    ['ENOTDIR', 'a part of its path is a file, as Linux says it'],
  ])('takes %s for no note: %s', async (code) => {
    answerWith(code);

    expect(await note.exists()).toBe(false);
    expect(await note.restore()).toEqual([]);
  });

  it('stops at any other error, since a note may be there', async () => {
    answerWith('EACCES');

    expect(await rejectionOf(note.exists())).toMatchObject({ code: 'GIT_SETTINGS_NOTE_INVALID' });
    expect(await rejectionOf(note.restore())).toMatchObject({ code: 'GIT_SETTINGS_NOTE_INVALID' });
  });
});
