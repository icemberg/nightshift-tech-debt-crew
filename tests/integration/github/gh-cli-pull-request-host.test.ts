import { dirname } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { rateLimitWaiter } from '../../../src/application/rate-limits.ts';
import { PermanentError, TransientError } from '../../../src/domain/errors.ts';
import { GhCliPullRequestHost } from '../../../src/infrastructure/github/gh-cli-pull-request-host.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import { installFakeBinaries, type FakeBinaries } from '../../support/bin/fake-binaries.ts';
import type { FakeCliRule } from '../../support/bin/fake-cli.ts';
import { aPullRequest, readGitHub, writeGitHub } from '../../support/bin/fake-github.ts';
import { runnerWith } from '../../support/fake-tools.ts';
import { NOW } from '../../support/domain.ts';
import { fileExists } from '../../support/harness-fs.ts';
import { ScriptedRunner } from '../../support/scripted-runner.ts';
import { aWorld } from '../../support/use-case-world.ts';

const REPO = ['--repo', 'example/target'];
const SHA = 'a'.repeat(40);
const BRANCH = 'nightshift/AX-1';
const DRAFT = {
  branch: BRANCH,
  base: 'main',
  title: 'fix: java:S1118 (AX-1)',
  body: 'First line, with `code` & "quotes".\n\nLast line: 100% caf\u00e9.',
};
const VIEW = ['--json', 'number,url,state,headRefOid,mergeable,mergeStateStatus'];

function hostWith(...results: ConstructorParameters<typeof ScriptedRunner>): {
  host: GhCliPullRequestHost;
  runner: ScriptedRunner;
} {
  const runner = new ScriptedRunner(...results);
  return { host: new GhCliPullRequestHost(runner, { repoSlug: 'example/target' }), runner };
}

function view(overrides: Readonly<Record<string, unknown>> = {}): { stdout: string } {
  const details = {
    number: 1,
    url: 'https://github.com/example/target/pull/1',
    state: 'OPEN',
    headRefOid: SHA,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
  };
  return { stdout: JSON.stringify({ ...details, ...overrides }) };
}

describe('GhCliPullRequestHost with fake gh', { timeout: 60_000 }, () => {
  let fakes: FakeBinaries | undefined;

  afterEach(() => {
    fakes?.cleanup();
    fakes = undefined;
  });

  function start(...rules: FakeCliRule[]): { host: GhCliPullRequestHost; gh: FakeBinaries } {
    fakes = installFakeBinaries({ gh: { rules, stateful: true } });
    const host = new GhCliPullRequestHost(runnerWith(fakes), { repoSlug: 'example/target' });
    return { host, gh: fakes };
  }

  it('lists, then creates with the body in a temp file that is removed', async () => {
    const { host, gh } = start();

    const pr = await host.findOrOpen(DRAFT);

    expect(pr).toEqual({
      number: 1,
      url: 'https://github.com/example/target/pull/1',
      state: 'OPEN',
    });
    const refs = ['--head', BRANCH, '--base', 'main'];
    const [list, create] = gh.calls();
    const bodyFile = create?.args.at(-1) ?? '';
    expect(list?.args).toEqual([
      ...['pr', 'list', ...REPO, ...refs, '--state', 'open', '--limit', '100'],
      ...['--json', 'number,url,state,isCrossRepository'],
    ]);
    expect(create?.args).toEqual([
      ...['pr', 'create', ...REPO, ...refs, '--title', DRAFT.title, '--body-file', bodyFile],
    ]);
    expect(create?.input).toBe(DRAFT.body);
    expect(fileExists(dirname(bodyFile))).toBe(false);
  });

  it('does not take the pull request of a fork for its own', async () => {
    const { host, gh } = start();
    writeGitHub(gh.dir, { heads: {}, pullRequests: [aPullRequest({ isCrossRepository: true })] });

    expect((await host.findOrOpen(DRAFT)).number).toBe(2);
  });

  it('finds an open pull request by its branch alone, but not one of a fork', async () => {
    const { host, gh } = start();
    const fork = aPullRequest({ isCrossRepository: true });
    const own = aPullRequest({ number: 2, base: 'release' });
    writeGitHub(gh.dir, { heads: {}, pullRequests: [fork, own] });

    expect(await host.findOpen(BRANCH)).toEqual({
      number: 2,
      url: 'https://github.com/example/target/pull/2',
      state: 'OPEN',
    });
    writeGitHub(gh.dir, { heads: {}, pullRequests: [fork] });
    expect(await host.findOpen(BRANCH)).toBeUndefined();
    expect(gh.calls()[0]?.args).toEqual([
      ...['pr', 'list', ...REPO, '--head', BRANCH, '--state', 'open', '--limit', '100'],
      ...['--json', 'number,url,state,isCrossRepository'],
    ]);
  });

  it('merges the exact commit with a merge commit, and checks that it happened', async () => {
    const { host, gh } = start();
    writeGitHub(gh.dir, { heads: { [BRANCH]: SHA }, pullRequests: [aPullRequest()] });

    await host.merge(1, SHA);

    expect(gh.calls().map((call) => call.args)).toEqual([
      ['pr', 'view', '1', ...REPO, ...VIEW],
      ['pr', 'merge', '1', ...REPO, '--merge', '--match-head-commit', SHA],
      ['pr', 'view', '1', ...REPO, ...VIEW],
    ]);
    expect(readGitHub(gh.dir).pullRequests[0]?.state).toBe('MERGED');
  });

  it('closes with a note, once', async () => {
    const { host, gh } = start();
    writeGitHub(gh.dir, { heads: {}, pullRequests: [aPullRequest()] });

    await host.close(1, 'Gate failed twice.');
    await host.close(1, 'Gate failed twice.');

    expect(readGitHub(gh.dir).pullRequests[0]).toMatchObject({
      state: 'CLOSED',
      comments: ['Gate failed twice.'],
    });
  });

  it('edits the title and the body, with the body in a temp file that is removed', async () => {
    const { host, gh } = start();
    writeGitHub(gh.dir, { heads: {}, pullRequests: [aPullRequest()] });

    await host.describe(1, { title: DRAFT.title, body: DRAFT.body });

    const edit = gh.calls().at(-1);
    const bodyFile = edit?.args.at(-1) ?? '';
    expect(edit?.args).toEqual([
      ...['pr', 'edit', '1', ...REPO, '--title', DRAFT.title, '--body-file', bodyFile],
    ]);
    expect(edit?.input).toBe(DRAFT.body);
    expect(fileExists(dirname(bodyFile))).toBe(false);
  });

  it('takes the line ends and the last blank line that GitHub changes for no difference', async () => {
    const { host, gh } = start();
    const pr = aPullRequest({ title: 'T', body: 'One.\r\n\r\nTwo.\r\n' });
    writeGitHub(gh.dir, { heads: {}, pullRequests: [pr] });

    expect(await host.describe(1, { title: 'T', body: 'One.\n\nTwo.' })).toBe(false);
    expect(gh.calls()).toHaveLength(1);
  });

  it('uses a label the repository has already, as it is', async () => {
    const { host, gh } = start();
    const labels = ['needs-human', 'needs-human-soon'];
    writeGitHub(gh.dir, { heads: {}, pullRequests: [aPullRequest()], labels });

    await host.addLabel(1, { name: 'needs-human', color: 'D93F0B', description: 'For a person' });

    expect(gh.calls().map(({ args }) => args.slice(0, 2).join(' '))).toEqual([
      'pr view',
      'label list',
      'pr edit',
    ]);
    expect(gh.calls().at(-1)?.args).toEqual([
      ...['pr', 'edit', '1', ...REPO, '--add-label', 'needs-human'],
    ]);
  });

  it('makes a missing label with its colour and description', async () => {
    const { host, gh } = start();
    const labels = ['needs-human-soon'];
    writeGitHub(gh.dir, { heads: {}, pullRequests: [aPullRequest()], labels });

    await host.addLabel(1, { name: 'needs-human', color: 'D93F0B', description: 'For a person' });

    expect(gh.calls()[2]?.args).toEqual([
      ...['label', 'create', 'needs-human', ...REPO],
      ...['--color', 'D93F0B', '--description', 'For a person'],
    ]);
    expect(readGitHub(gh.dir).pullRequests[0]?.labels).toEqual(['needs-human']);
  });

  it('removes the body file when gh fails', async () => {
    const rule = { args: ['pr', 'create'], exitCode: 1, stderr: 'GraphQL: No commits between' };
    const { host, gh } = start(rule);

    expect(await rejectionOf(host.findOrOpen(DRAFT))).toMatchObject({ code: 'GH_FAILED' });

    expect(fileExists(dirname(gh.calls().at(-1)?.args.at(-1) ?? ''))).toBe(false);
  });
});

describe('GhCliPullRequestHost', () => {
  it('passes no token and turns prompts off, outside the target repository', async () => {
    const { host, runner } = hostWith(view({ state: 'MERGED' }));

    await host.merge(1, SHA);

    expect(runner.requests[0]).toMatchObject({ command: 'gh', timeoutMs: 60_000 });
    expect(runner.requests[0]?.env).toEqual({
      GH_PROMPT_DISABLED: '1',
      GH_NO_UPDATE_NOTIFIER: '1',
      NO_COLOR: '1',
    });
  });

  it.each([
    ['GH_AUTH', 4, 'To get started with GitHub CLI, please run:  gh auth login'],
    ['GH_AUTH', 1, 'HTTP 401: Bad credentials (https://api.github.com/graphql)'],
    ['GH_AUTH', 1, 'HTTP 403: Resource not accessible by personal access token'],
    ['PR_NOT_FOUND', 1, 'GraphQL: Could not resolve to a PullRequest with the number of 1.'],
    ['GH_FAILED', 1, "GraphQL: Could not resolve to a Repository with the name 'a/b'."],
    ['GH_FAILED', 1, ''],
  ])('reports %s as permanent (exit %i: %s)', async (code, exitCode, stderr) => {
    const { host } = hostWith({ exitCode, stderr });

    const error = await rejectionOf(host.close(1, 'note'));

    expect(error).toBeInstanceOf(PermanentError);
    expect(error).toMatchObject({ code });
  });

  it.each([
    'Post "https://api.github.com/graphql": context deadline exceeded',
    'error connecting to api.github.com',
    'dial tcp: lookup api.github.com: no such host',
    'HTTP 502: Bad Gateway',
  ])('reports a failure that may pass as transient: %s', async (stderr) => {
    const { host } = hostWith({ exitCode: 1, stderr });

    const error = await rejectionOf(host.findOrOpen(DRAFT));

    expect(error).toBeInstanceOf(TransientError);
    expect(error).toMatchObject({ code: 'GH_UNAVAILABLE' });
  });

  describe('at a rate limit', () => {
    const EXCEEDED = 'HTTP 403: API rate limit exceeded for user ID 1';
    const resetIn = (seconds: number): number => NOW.getTime() / 1_000 + seconds;
    const limits = (resources: object) => ({ stdout: JSON.stringify({ resources }) });

    /** The host in a shift that ends in two hours. */
    function waiting(...results: ConstructorParameters<typeof ScriptedRunner>) {
      const world = aWorld();
      const endsAt = new Date(NOW.getTime() + 2 * 3_600_000);
      const runner = new ScriptedRunner(...results);
      const host = new GhCliPullRequestHost(runner, {
        repoSlug: 'example/target',
        waitAsAsked: rateLimitWaiter({ ...world, endsAt }),
        now: () => world.clock.now(),
      });
      const waitedMs = (): number => world.clock.now().getTime() - NOW.getTime();
      return { host, runner, world, waitedMs };
    }

    it('waits until the used-up limit resets, then runs the same command again', async () => {
      const { host, runner, world, waitedMs } = waiting(
        { exitCode: 1, stderr: EXCEEDED },
        limits({
          core: { remaining: 12, reset: resetIn(3_000) },
          graphql: { remaining: 0, reset: resetIn(600) },
          code_search: { remaining: 0, reset: resetIn(5_000) },
        }),
        { stdout: '[]' },
      );

      expect(await host.findOpen(BRANCH)).toBeUndefined();

      expect(waitedMs()).toBe(601_000);
      expect(runner.requests[1]?.args).toEqual(['api', 'rate_limit']);
      expect(runner.requests[2]?.args).toEqual(runner.requests[0]?.args);
      expect(await world.runLog.readAll()).toMatchObject([
        { event: 'rate_limit.waiting', data: { service: 'github', command: 'gh pr list' } },
      ]);
    });

    it.each([
      ['a secondary limit', 'HTTP 403: You have exceeded a secondary rate limit', []],
      ['a limit it finds no more', EXCEEDED, [limits({ core: { remaining: 9, reset: 0 } })]],
      ['limits it cannot read', EXCEEDED, [{ stdout: 'Welcome to gh' }]],
      ['limits it cannot ask for', 'HTTP 429: Too Many Requests', [{ exitCode: 1 }]],
    ])('waits a minute for %s', async (_what, stderr, answers) => {
      const { host, waitedMs } = waiting({ exitCode: 1, stderr }, ...answers, { stdout: '[]' });

      await host.findOpen(BRANCH);

      expect(waitedMs()).toBe(60_000);
    });

    it('is no answer of GitHub to a merge: the merge is tried again after the wait', async () => {
      const { host, runner } = waiting(
        view(),
        { exitCode: 1, stderr: 'GraphQL: secondary rate limit' },
        { exitCode: 0 },
        view({ state: 'MERGED' }),
      );

      await host.merge(1, SHA);

      expect(runner.requests.map(({ args }) => args[1])).toEqual([
        'view',
        'merge',
        'merge',
        'view',
      ]);
    });

    it('is thrown at once outside a shift', async () => {
      const { host } = hostWith({ exitCode: 1, stderr: 'secondary rate limit' });

      expect(await rejectionOf(host.findOpen(BRANCH))).toMatchObject({ code: 'RATE_LIMITED' });
    });
  });

  it('reports a timeout as transient', async () => {
    const { host } = hostWith({ status: 'TIMED_OUT', exitCode: null });

    expect(await rejectionOf(host.close(1, 'note'))).toMatchObject({
      name: 'TransientError',
      code: 'GH_TIMEOUT',
    });
  });

  it('reports a stopped command as permanent, so nothing retries it', async () => {
    const { host } = hostWith({ status: 'INTERRUPTED', exitCode: null });

    expect(await rejectionOf(host.close(1, 'note'))).toMatchObject({
      name: 'PermanentError',
      code: 'INTERRUPTED',
    });
  });

  it.each([
    ['text that is not JSON', 'a new release of gh is available'],
    ['the wrong shape', '[{"number":"1"}]'],
  ])('refuses a list that is %s', async (_what, stdout) => {
    const { host } = hostWith({ stdout });

    expect(await rejectionOf(host.findOrOpen(DRAFT))).toMatchObject({ code: 'INVALID_RESPONSE' });
  });

  it.each([
    ['GH_UNAVAILABLE', { exitCode: 1, stderr: 'HTTP 502: Bad Gateway' }],
    ['GH_AUTH', { exitCode: 4, stderr: 'please run:  gh auth login' }],
    ['INVALID_RESPONSE', { stdout: 'a new release of gh is available' }],
  ])('does not take %s for "no open pull request"', async (code, result) => {
    const { host } = hostWith(result);

    expect(await rejectionOf(host.findOpen(BRANCH))).toMatchObject({ code });
  });

  it('refuses a new pull request without an address', async () => {
    const { host } = hostWith({ stdout: '[]' }, { stdout: 'Creating pull request\n' });

    expect(await rejectionOf(host.findOrOpen(DRAFT))).toMatchObject({ code: 'INVALID_RESPONSE' });
  });

  describe('merge', () => {
    it.each([
      ['PR_CLOSED', { state: 'CLOSED' }],
      ['HEAD_MOVED', { headRefOid: 'b'.repeat(40) }],
      ['MERGE_CONFLICT', { mergeable: 'CONFLICTING' }],
      ['MERGE_BLOCKED', { mergeStateStatus: 'BLOCKED' }],
      ['MERGE_BLOCKED', { mergeStateStatus: 'BEHIND' }],
      ['MERGE_BLOCKED', { mergeStateStatus: 'DRAFT' }],
    ])('refuses with %s before it tries: %j', async (code, details) => {
      const { host, runner } = hostWith(view(details));

      expect(await rejectionOf(host.merge(1, SHA))).toMatchObject({ code });
      expect(runner.requests).toHaveLength(1);
    });

    it('finds the reason afterwards when GitHub did not know it before', async () => {
      const unknown = view({ mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' });
      const { host } = hostWith(
        unknown,
        { exitCode: 1, stderr: 'Pull request #1 is not mergeable' },
        view({ mergeable: 'CONFLICTING' }),
      );

      expect(await rejectionOf(host.merge(1, SHA))).toMatchObject({ code: 'MERGE_CONFLICT' });
    });

    it('is worth a retry while GitHub still does not know', async () => {
      const unknown = view({ mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' });
      const failed = { exitCode: 1, stderr: 'Pull request #1 is not mergeable' };
      const { host } = hostWith(unknown, failed, unknown);

      const error = await rejectionOf(host.merge(1, SHA));

      expect(error).toBeInstanceOf(TransientError);
      expect(error).toMatchObject({ code: 'MERGE_STATE_UNKNOWN' });
    });

    it('succeeds when the merge happened although gh reported a failure', async () => {
      const { host } = hostWith(
        view(),
        { exitCode: 1, stderr: 'HTTP 502: Bad Gateway' },
        view({ state: 'MERGED' }),
      );

      await expect(host.merge(1, SHA)).resolves.toBeUndefined();
    });

    it('does not believe a success while the pull request is still open', async () => {
      const { host } = hostWith(view(), { exitCode: 0 }, view());

      expect(await rejectionOf(host.merge(1, SHA))).toMatchObject({ code: 'MERGE_BLOCKED' });
    });

    it('passes on why gh failed when the pull request itself looks fine', async () => {
      const stderr = 'HTTP 403: Resource not accessible by personal access token';
      const { host } = hostWith(view(), { exitCode: 1, stderr }, view());

      expect(await rejectionOf(host.merge(1, SHA))).toMatchObject({ code: 'GH_AUTH' });
    });
  });
});
