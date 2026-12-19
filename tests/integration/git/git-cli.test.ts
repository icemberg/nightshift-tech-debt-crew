import { describe, expect, it } from 'vitest';

import { PermanentError, TransientError } from '../../../src/domain/errors.ts';
import { GitCli } from '../../../src/infrastructure/git/git-cli.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import { canaryMarker } from '../../support/canary-secrets.ts';
import { everythingShownBy } from '../../support/error-text.ts';
import { ScriptedRunner } from '../../support/scripted-runner.ts';

function gitWith(...results: ConstructorParameters<typeof ScriptedRunner>): {
  git: GitCli;
  runner: ScriptedRunner;
} {
  const runner = new ScriptedRunner(...results);
  return { git: new GitCli({ runner, repoPath: '/repo' }), runner };
}

describe('GitCli', () => {
  it('runs git in the repository with hooks, maintenance and prompts off', async () => {
    const { git, runner } = gitWith({ stdout: 'out' }, { stdout: 'out' });

    expect(await git.local(['status'])).toBe('out');
    expect(await git.remote(['fetch'])).toBe('out');

    const [local, remote] = runner.requests;
    expect(local).toMatchObject({
      command: 'git',
      cwd: '/repo',
      timeoutMs: 60_000,
      env: {
        GIT_TERMINAL_PROMPT: '0',
        GCM_INTERACTIVE: 'never',
        LC_ALL: 'C',
        GIT_NO_REPLACE_OBJECTS: '1',
      },
    });
    expect(local?.args.at(-1)).toBe('status');
    expect(local?.args).toEqual(
      expect.arrayContaining([
        'core.hooksPath=/dev/null',
        'core.askPass=',
        'maintenance.auto=false',
      ]),
    );
    expect(remote?.timeoutMs).toBe(120_000);
  });

  it('reads exit code 1 of a query as "no"', async () => {
    const { git } = gitWith({ exitCode: 1 }, { exitCode: 128, stderr: 'fatal: bad object' });

    expect(await git.query(['symbolic-ref'])).toBeUndefined();
    expect(await rejectionOf(git.query(['symbolic-ref']))).toMatchObject({ code: 'GIT_FAILED' });
  });

  it('reports a local failure as permanent, with what git said', async () => {
    const { git } = gitWith({ exitCode: 128, stderr: "fatal: Unable to create 'index.lock'\n" });

    const error = await rejectionOf(git.local(['add', '--all']));

    expect(error).toBeInstanceOf(PermanentError);
    expect(error).toMatchObject({
      code: 'GIT_FAILED',
      message: "git add failed (exit 128): fatal: Unable to create 'index.lock'",
    });
  });

  it.each([
    'fatal: unable to access: Could not resolve host: github.com',
    'fatal: unable to access: The requested URL returned error: 503',
    'ssh: connect to host github.com port 22: Connection timed out',
  ])('reports a remote failure as transient: %s', async (stderr) => {
    const { git } = gitWith({ exitCode: 128, stderr });

    const error = await rejectionOf(git.remote(['fetch']));

    expect(error).toBeInstanceOf(TransientError);
    expect(error).toMatchObject({ code: 'GIT_REMOTE_FAILED' });
  });

  it.each([
    ['GIT_AUTH', "fatal: Authentication failed for 'https://github.com/a/b.git/'"],
    [
      'GIT_AUTH',
      "fatal: could not read Username for 'https://github.com': terminal prompts disabled",
    ],
    ['GIT_AUTH', 'git@github.com: Permission denied (publickey).'],
    ['GIT_AUTH', 'fatal: unable to access: The requested URL returned error: 403'],
    ['GIT_REMOTE_NOT_FOUND', 'remote: Repository not found.'],
    ['GIT_REMOTE_NOT_FOUND', "fatal: couldn't find remote ref refs/heads/main"],
    ['GIT_PUSH_REJECTED', '!\tabc:refs/heads/nightshift/AX-1\t[remote rejected] (hook declined)'],
    ['REMOTE_BRANCH_MOVED', '!\tabc:refs/heads/nightshift/AX-1\t[rejected] (stale info)'],
  ])('reports %s as permanent', async (code, output) => {
    const { git } = gitWith({ exitCode: 1, stdout: output });

    const error = await rejectionOf(git.remote(['push']));

    expect(error).toBeInstanceOf(PermanentError);
    expect(error).toMatchObject({ code });
  });

  it('reports a timeout as transient', async () => {
    const { git } = gitWith({ status: 'TIMED_OUT', exitCode: null });

    const error = await rejectionOf(git.remote(['fetch']));

    expect(error).toBeInstanceOf(TransientError);
    expect(error).toMatchObject({
      code: 'GIT_TIMEOUT',
      message: 'git fetch did not finish in 120 s',
    });
  });

  it('reports a stopped command as permanent, so nothing retries it', async () => {
    const { git } = gitWith({ status: 'INTERRUPTED', exitCode: null });

    const error = await rejectionOf(git.remote(['fetch']));

    expect(error).toBeInstanceOf(PermanentError);
    expect(error).toMatchObject({
      code: 'INTERRUPTED',
      message: 'git fetch was stopped because the crew is stopping',
    });
  });

  it('refuses output that was cut off', async () => {
    const { git } = gitWith({ truncated: true });

    expect(await rejectionOf(git.local(['diff-tree']))).toMatchObject({
      code: 'GIT_OUTPUT_TOO_LARGE',
    });
  });

  it('removes the credentials of a URL from its errors and keeps them short', async () => {
    // Built at runtime, so secret scanners find no credential in this file.
    const marker = canaryMarker('git');
    const url = ['https://', `user:${marker}`, '@host/r.git/'].join('');
    const stderr = `${'x '.repeat(1_000)}fatal: unable to access '${url}'`;
    const { git } = gitWith({ exitCode: 128, stderr });

    const error = await rejectionOf(git.remote(['fetch']));

    expect(everythingShownBy(error)).not.toContain(marker);
    expect((error as Error).message).toContain('https://***@host/r.git/');
    expect((error as Error).message.length).toBeLessThan(600);
  });
});
