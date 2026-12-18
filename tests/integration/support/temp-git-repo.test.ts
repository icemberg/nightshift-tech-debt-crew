import { afterEach, describe, expect, it } from 'vitest';

import { TEST_GIT_IDENTITY, TempGitRepo } from '../../support/temp-git-repo.ts';

describe('TempGitRepo', { timeout: 30_000 }, () => {
  let repo: TempGitRepo | undefined;

  afterEach(() => {
    repo?.cleanup();
    repo = undefined;
  });

  it('pushes its first commit to its bare origin', async () => {
    repo = await TempGitRepo.create({ files: { 'src/App.java': 'class App {}\n' } });

    expect(await repo.originBranches()).toEqual(['main']);
    expect(await repo.commitCount('main')).toBe(1);
    expect(await repo.git(['rev-parse', 'origin/main'])).toBe(
      await repo.git(['rev-parse', 'main']),
    );
  });

  it('shows a pushed branch on origin', async () => {
    repo = await TempGitRepo.create();
    await repo.git(['switch', '--quiet', '--create', 'nightshift/AX-1']);
    repo.writeFile('src/App.java', 'class App {}\n');
    await repo.git(['add', '--all']);
    await repo.git(['commit', '--quiet', '--message', 'fix: add App']);

    await repo.git(['push', '--quiet', 'origin', 'nightshift/AX-1']);

    expect(await repo.originBranches()).toEqual(['main', 'nightshift/AX-1']);
    expect(await repo.commitCount('nightshift/AX-1')).toBe(2);
  });

  it('commits as the test identity, without reading your git config', async () => {
    repo = await TempGitRepo.create();

    const author = await repo.git(['log', '-1', '--format=%an <%ae>|%cn <%ce>']);

    const identity = `${TEST_GIT_IDENTITY.name} <${TEST_GIT_IDENTITY.email}>`;
    expect(author.trim()).toBe(`${identity}|${identity}`);
    await expect(repo.git(['config', 'user.name'])).rejects.toThrow();
  });

  it('keeps line endings exactly as written', async () => {
    repo = await TempGitRepo.create({ files: { 'crlf.txt': 'one\r\ntwo\n' } });

    expect(await repo.git(['show', 'HEAD:crlf.txt'])).toBe('one\r\ntwo\n');
  });
});
