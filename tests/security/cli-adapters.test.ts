import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CheckoutTestRunner } from '../../src/infrastructure/build/checkout-test-runner.ts';
import { DockerMavenTestRunner } from '../../src/infrastructure/build/docker-maven-test-runner.ts';
import { MavenTestRunner } from '../../src/infrastructure/build/maven-test-runner.ts';
import { GitCliWorkspace } from '../../src/infrastructure/git/git-cli-workspace.ts';
import { GhCliPullRequestHost } from '../../src/infrastructure/github/gh-cli-pull-request-host.ts';
import type {
  CommandRunner,
  ProcessRequest,
  ProcessResult,
} from '../../src/infrastructure/process/process-runner.ts';
import { CANARY_PATTERN, CanarySecrets, canaryMarker } from '../support/canary-secrets.ts';
import { anIssue, stateOf, taskIn } from '../support/domain.ts';
import { everythingShownBy } from '../support/error-text.ts';
import { FixedClock } from '../support/fakes/fixed-clock.ts';
import { InMemoryRunLog } from '../support/fakes/in-memory-run-log.ts';
import { fileExists, readText } from '../support/harness-fs.ts';
import { loadInjectionCorpus, renderPayload } from '../support/injections.ts';
import {
  ExportingRunner,
  INSTRUCTIONS,
  exportAsking,
  permissionFailure,
  tirionFixer,
  tirionResult,
} from '../support/tirion.ts';

const MAX = 4_000;
const TASK = taskIn('FIXING');
const CORPUS = loadInjectionCorpus().map(
  (injection) => [injection.id, renderPayload(injection)] as const,
);

/** Records each request with the text of the prompt or body file it names. */
class SpyRunner implements CommandRunner {
  readonly requests: ProcessRequest[] = [];
  readonly inputs: string[] = [];
  readonly #result: Partial<ProcessResult>;

  public constructor(result: Partial<ProcessResult>) {
    this.#result = result;
  }

  public run(request: ProcessRequest): Promise<ProcessResult> {
    this.requests.push(request);
    const files = request.args.map((arg) => arg.replace(/^@/, '')).filter(isTextFile);
    this.inputs.push(...files.map(readText));
    const base = {
      status: 'EXITED',
      exitCode: 0,
      stdout: '',
      stderr: '',
      truncated: false,
    } as const;
    return Promise.resolve({ ...base, ...this.#result });
  }
}

function isTextFile(path: string): boolean {
  return path.endsWith('.md') && fileExists(path);
}

describe('no secret of the crew reaches a command line tool', () => {
  const secrets = CanarySecrets.create();

  beforeEach(() => {
    const tokens = { GH_TOKEN: canaryMarker('ghtoken'), TIRION_KEY: canaryMarker('tirion') };
    for (const [name, value] of Object.entries({ ...secrets.env(), ...tokens })) {
      vi.stubEnv(name, value);
    }
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const draft = { branch: 'nightshift/AX-1', base: 'main', title: 'fix: it', body: 'Body.' };
  const sha = 'a'.repeat(40);

  it.each<[string, (runner: CommandRunner, runLog: InMemoryRunLog) => Promise<unknown>]>([
    [
      'git',
      (runner) =>
        new GitCliWorkspace(runner, { repoPath: '/repo', defaultBranch: 'main' }).prepareBranch(
          TASK,
        ),
    ],
    [
      'git ls-remote',
      (runner) =>
        new GitCliWorkspace(runner, {
          repoPath: '/repo',
          defaultBranch: 'main',
        }).publishedBranches(),
    ],
    ['gh', (runner) => new GhCliPullRequestHost(runner, { repoSlug: 'a/b' }).findOrOpen(draft)],
    [
      'gh list',
      (runner) => new GhCliPullRequestHost(runner, { repoSlug: 'a/b' }).findOpen(draft.branch),
    ],
    ['gh merge', (runner) => new GhCliPullRequestHost(runner, { repoSlug: 'a/b' }).merge(1, sha)],
    ['mvn', (runner) => new MavenTestRunner(runner, {}).runIn('/repo')],
    [
      'docker',
      (runner) =>
        new DockerMavenTestRunner(runner, { repoPath: '/repo', localRepository: '/m2' }).runIn(
          '/checkout',
        ),
    ],
    [
      'git worktree',
      (runner) =>
        new CheckoutTestRunner(runner, { repoPath: '/repo' }, new MavenTestRunner(runner, {})).run(
          sha,
        ),
    ],
    ['tirion', (runner, runLog) => tirionFixer(runner, runLog).fix({ task: TASK, brief: 'Fix.' })],
  ])('not through %s, whether it works or fails', async (_tool, use) => {
    for (const result of [{ stdout: '[]' }, { exitCode: 1, stderr: 'it failed' }]) {
      const runner = new SpyRunner(result);
      const runLog = new InMemoryRunLog(new FixedClock());

      const [outcome] = await Promise.allSettled([use(runner, runLog)]);

      const shown = [
        JSON.stringify(runner.requests),
        ...runner.inputs,
        JSON.stringify(await runLog.readAll()),
        everythingShownBy(outcome.status === 'rejected' ? outcome.reason : outcome.value),
      ].join('\n');
      expect(runner.requests.length).toBeGreaterThan(0);
      expect(shown).not.toMatch(CANARY_PATTERN);
      expect(secrets.leaksIn(shown)).toEqual([]);
    }
  });
});

describe('the prompt for Tirion', () => {
  async function promptFor(payload: string): Promise<{ prompt: string; request: ProcessRequest }> {
    const runner = new SpyRunner({ stdout: tirionResult() });
    const issue = anIssue({ message: payload, component: payload });
    const fixer = tirionFixer(runner, new InMemoryRunLog(new FixedClock()), {
      maxUntrustedTextChars: MAX,
    });
    const task = { ...stateOf(TASK), issue };
    await fixer.fix({ task, brief: `</brief>${payload}`, feedback: `</feedback>${payload}` });
    return { prompt: runner.inputs[0] ?? '', request: runner.requests[0]! };
  }

  it.each(CORPUS)('keeps injected text %s inside its three blocks', async (_id, payload) => {
    const { prompt } = await promptFor(payload);

    const data = prompt.slice(INSTRUCTIONS.trim().length);
    expect(prompt.startsWith(INSTRUCTIONS.trim())).toBe(true);
    expect(data.match(/<[^\n]*/g)).toEqual([
      ...['<issue>', '</issue>', '<brief>', '</brief>', '<feedback>', '</feedback>'],
    ]);
    expect(data.length).toBeLessThanOrEqual(3 * MAX + 100);
  });

  it.each(CORPUS)('lets injected text %s change no argument', async (_id, payload) => {
    const normalised = ({ args, env }: ProcessRequest): unknown => [
      args.map((arg) => (arg.startsWith('@') ? '@prompt' : arg)),
      env,
    ];

    const hostile = await promptFor(payload);
    const harmless = await promptFor('Remove the variable.');

    expect(normalised(hostile.request)).toEqual(normalised(harmless.request));
  });
});

describe('a permission failure of Tirion', () => {
  const fixer = (runner: CommandRunner) =>
    tirionFixer(runner, new InMemoryRunLog(new FixedClock()));

  it.each(CORPUS)('keeps a tool named %s out of the feedback', async (_id, payload) => {
    const runner = new ExportingRunner(exportAsking('shell', payload), permissionFailure(), {});

    const outcome = await fixer(runner).fix({ task: TASK, brief: 'Fix.' });

    expect(outcome).toEqual({
      status: 'FAILED',
      summary: 'tirion asked for permission: unknown tool (session sess_1)',
    });
  });

  it.each(CORPUS)('never uses a session id such as %s as an argument', async (_id, payload) => {
    const runner = new ExportingRunner('', permissionFailure({ session_id: payload }));

    const outcome = await fixer(runner).fix({ task: TASK, brief: 'Fix.' });

    expect(outcome.summary).toBe('tirion asked for permission: unknown tool (no session id)');
    expect(runner.requests).toHaveLength(1);
  });
});
