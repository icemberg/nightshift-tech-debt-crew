import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { GitCliWorkspace } from '../../../src/infrastructure/git/git-cli-workspace.ts';
import { GitSettingsNote } from '../../../src/infrastructure/git/git-settings-note.ts';
import { ProcessRunner } from '../../../src/infrastructure/process/process-runner.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import { taskIn } from '../../support/domain.ts';
import { FixedClock } from '../../support/fakes/fixed-clock.ts';
import { fileExists, readText, writeText } from '../../support/harness-fs.ts';
import { TempFolders } from '../../support/temp-folders.ts';
import { TempGitRepo } from '../../support/temp-git-repo.ts';

const TASK = taskIn('FIXING');
const EVIL = '[core]\n\tfsmonitor = evil\n';

describe('GitSettingsNote', { timeout: 60_000 }, () => {
  const folders = new TempFolders();
  let repo: TempGitRepo | undefined;

  afterEach(() => {
    repo?.cleanup();
    repo = undefined;
    folders.removeAll();
  });

  async function aWatchedRepo() {
    repo = await TempGitRepo.create({ files: { 'a.txt': 'a\n', '.gitattributes': '* text\n' } });
    const path = join(folders.create('state'), 'git-settings.json');
    const note = new GitSettingsNote(path, repo.workDir, new FixedClock());
    const workspace = new GitCliWorkspace(new ProcessRunner({ env: repo.env }), {
      repoPath: repo.workDir,
      defaultBranch: repo.defaultBranch,
      settingsNote: note,
    });
    await workspace.prepareBranch(TASK);
    await workspace.watchHiddenChanges(TASK);
    return { repo, note, path, workspace, config: join(repo.workDir, '.git', 'config') };
  }

  it('puts the settings back after a crash, before anything runs git', async () => {
    const { repo: target, note, path, config } = await aWatchedRepo();
    const before = readText(config);
    target.writeFile('.git/config', EVIL);
    target.writeFile('.git/info/attributes', '* filter=evil\n');

    expect(await note.restore()).toEqual(['.git/config', '.git/info/attributes']);

    expect(readText(config)).toBe(before);
    expect(fileExists(join(target.workDir, '.git', 'info', 'attributes'))).toBe(false);
    expect(fileExists(path)).toBe(false);
    expect(await note.restore()).toEqual([]);
  });

  it('is gone once the crew itself has put them back', async () => {
    const { path, workspace } = await aWatchedRepo();
    expect(fileExists(path)).toBe(true);

    await workspace.undoHiddenChanges(TASK);

    expect(fileExists(path)).toBe(false);
  });

  it.each([
    ['no JSON', '{'],
    ['a path outside the repository', JSON.stringify({ version: 1, files: { '../x': '' } })],
  ])('stops at a note it cannot trust: %s', async (_what, text) => {
    const { note, path, config } = await aWatchedRepo();
    const before = readText(config);
    writeText(path, text);

    expect(await rejectionOf(note.restore())).toMatchObject({ code: 'GIT_SETTINGS_NOTE_INVALID' });
    expect(readText(config)).toBe(before);
  });
});
