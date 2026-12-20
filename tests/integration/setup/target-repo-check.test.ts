import { join } from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { ProcessRunner } from '../../../src/infrastructure/process/process-runner.ts';
import type { SetupCheck } from '../../../src/infrastructure/setup/setup-check.ts';
import {
  githubSlugOf,
  targetRepoCheck,
} from '../../../src/infrastructure/setup/target-repo-check.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import { canaryMarker } from '../../support/canary-secrets.ts';
import { everythingShownBy } from '../../support/error-text.ts';
import { TempFolders } from '../../support/temp-folders.ts';
import { TempGitRepo } from '../../support/temp-git-repo.ts';

const SLUG = 'icemberg/sample-java';

describe('githubSlugOf', () => {
  it.each([
    'https://github.com/icemberg/sample-java.git',
    'https://github.com/icemberg/sample-java',
    'https://github.com/icemberg/sample-java/',
    'https://GitHub.com/icemberg/sample-java.git',
    'https://someone@github.com/icemberg/sample-java.git',
    'git@github.com:icemberg/sample-java.git',
    'ssh://git@github.com/icemberg/sample-java.git',
    'ssh://git@github.com:22/icemberg/sample-java.git',
  ])('reads %s', (address) => {
    expect(githubSlugOf(address)).toBe(SLUG);
  });

  it.each([
    'https://github.com.example.com/icemberg/sample-java.git',
    'https://example.com/github.com/icemberg/sample-java.git',
    'https://github.com@example.com/icemberg/sample-java.git',
    'git@example.com:icemberg/sample-java.git',
    'http://github.com/icemberg/sample-java.git',
    'git://github.com/icemberg/sample-java.git',
    'https://github.com/icemberg',
    'https://github.com/icemberg/sample-java/extra',
    '/srv/git/icemberg/sample-java.git',
    'C:\\git\\sample-java.git',
    '',
  ])('refuses %j', (address) => {
    expect(githubSlugOf(address)).toBeUndefined();
  });
});

describe('targetRepoCheck', { timeout: 60_000 }, () => {
  const folders = new TempFolders();
  let repo: TempGitRepo;

  beforeAll(async () => {
    repo = await TempGitRepo.create({ files: { 'src/App.java': 'class App {}\n' } });
  }, 60_000);

  beforeEach(async () => {
    await repo.git(['remote', 'remove', 'origin']);
    await repo.git(['remote', 'add', 'origin', `https://github.com/${SLUG}.git`]);
  });

  afterAll(() => {
    repo.cleanup();
    folders.removeAll();
  });

  function check(repoPath = repo.workDir, repoSlug = SLUG): ReturnType<SetupCheck['run']> {
    const runner = new ProcessRunner({ env: repo.env });
    return targetRepoCheck(runner, { repoPath, repoSlug }).run();
  }

  it.each([SLUG, 'Icemberg/Sample-Java'])('passes for a clone of %s', async (slug) => {
    expect(await check(repo.workDir, slug)).toBe(`${repo.workDir} is a clone of ${slug}`);
  });

  it('refuses a clone of another repository', async () => {
    await repo.git(['remote', 'set-url', 'origin', 'git@github.com:someone/else.git']);

    expect(await rejectionOf(check())).toMatchObject({
      code: 'TARGET_REPO_MISMATCH',
      message: `origin fetches from someone/else, not TARGET_REPO_SLUG (${SLUG})`,
    });
  });

  it('refuses a clone that pushes somewhere else, also as one of several', async () => {
    const add = ['remote', 'set-url', '--add', '--push', 'origin'];
    await repo.git([...add, `https://github.com/${SLUG}.git`]);
    await repo.git([...add, 'https://github.com/someone/else.git']);

    expect(await rejectionOf(check())).toMatchObject({
      code: 'TARGET_REPO_MISMATCH',
      message: `origin pushes to someone/else, not TARGET_REPO_SLUG (${SLUG})`,
    });
  });

  it.each(['github.com/someone/else.git', 'example.com/r.git'])(
    'never shows a token in the address https://...@%s',
    async (rest) => {
      const marker = canaryMarker('origin');
      const address = ['https://', `user:${marker}`, `@${rest}`].join('');
      await repo.git(['remote', 'set-url', 'origin', address]);

      const error = await rejectionOf(check());

      expect(error).toMatchObject({ code: 'TARGET_REPO_MISMATCH' });
      expect(everythingShownBy(error)).not.toContain(marker);
    },
  );

  it('refuses a clone without an origin', async () => {
    await repo.git(['remote', 'rename', 'origin', 'upstream']);

    try {
      expect(await rejectionOf(check())).toMatchObject({ code: 'GIT_FAILED' });
    } finally {
      await repo.git(['remote', 'rename', 'upstream', 'origin']);
    }
  });

  it.each(['src', '.git'])('refuses the folder %s inside a clone', async (folder) => {
    expect(await rejectionOf(check(join(repo.workDir, folder)))).toMatchObject({
      code: 'TARGET_REPO_NOT_ROOT',
    });
  });

  it('refuses a folder that is no clone, or does not exist', async () => {
    const folder = folders.create('no-clone');

    expect(await rejectionOf(check(folder))).toMatchObject({ code: 'GIT_FAILED' });
    expect(await rejectionOf(check(join(folder, 'missing')))).toMatchObject({
      code: 'PROCESS_START_FAILED',
    });
  });
});
