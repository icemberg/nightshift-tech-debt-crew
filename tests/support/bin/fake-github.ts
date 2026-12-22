import { join } from 'node:path';

import { z } from 'zod';

import { fileExists, readText, writeText } from '../harness-fs.ts';
import { inputFileOf, type FakeAnswer } from './fake-cli.ts';

// A tiny GitHub for fake gh: it remembers pull requests between calls, in the fakes' folder. It runs
// as a plain `node` script too, so it keeps to erasable TypeScript and relative imports.

const pullRequestSchema = z.strictObject({
  number: z.int().positive(),
  branch: z.string(),
  base: z.string(),
  title: z.string(),
  body: z.string(),
  state: z.enum(['OPEN', 'CLOSED', 'MERGED']),
  isCrossRepository: z.boolean(),
  mergeable: z.enum(['MERGEABLE', 'CONFLICTING', 'UNKNOWN']),
  mergeStateStatus: z.enum(['CLEAN', 'BLOCKED', 'DIRTY', 'UNKNOWN']),
  /** What the user of gh, so the crew, wrote. */
  comments: z.array(z.string()),
  othersComments: z.array(z.string()).optional(),
  labels: z.array(z.string()).optional(),
});

const stateSchema = z.strictObject({
  /** The commit each branch points at. */
  heads: z.record(z.string(), z.string()),
  pullRequests: z.array(pullRequestSchema),
  /** The labels the repository has. */
  labels: z.array(z.string()).optional(),
});

export type GitHubPullRequest = z.infer<typeof pullRequestSchema>;
export type GitHubState = z.infer<typeof stateSchema>;

export function readGitHub(dir: string): GitHubState {
  const path = statePath(dir);
  return fileExists(path)
    ? stateSchema.parse(JSON.parse(readText(path)))
    : { heads: {}, pullRequests: [] };
}

export function writeGitHub(dir: string, state: GitHubState): void {
  writeText(statePath(dir), JSON.stringify(stateSchema.parse(state)));
}

export function aPullRequest(overrides: Partial<GitHubPullRequest> = {}): GitHubPullRequest {
  return {
    number: 1,
    branch: 'nightshift/AX-1',
    base: 'main',
    title: '',
    body: '',
    state: 'OPEN',
    isCrossRepository: false,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    comments: [],
    ...overrides,
  };
}

/** Answers the gh calls the crew makes, with the words of the real gh. */
export function answerAsGitHub(argv: readonly string[], dir: string): FakeAnswer {
  const state = readGitHub(dir);
  const [topic, action = '', number = ''] = argv;
  if (topic === 'api') {
    return json({ resources: { core: { remaining: 5_000, reset: 0 } } });
  }
  if (topic === 'label') {
    return answerAboutLabels(argv, dir, state);
  }
  if (action === 'list') {
    const base = flag(argv, 'base');
    const found = state.pullRequests.filter(
      (pr) =>
        pr.state === 'OPEN' &&
        pr.branch === flag(argv, 'head') &&
        (base === '' || pr.base === base),
    );
    return json(found.map((pr) => shown(pr, argv, state)));
  }
  if (action === 'create') {
    return create(argv, dir, state);
  }
  const pr = state.pullRequests.find((candidate) => String(candidate.number) === number);
  if (pr === undefined) {
    return failure(`Could not resolve to a PullRequest with the number of ${number}.`);
  }
  switch (action) {
    case 'view':
      return json(shown(pr, argv, state));
    case 'merge':
      return merge(pr, argv, dir, state);
    case 'edit':
      return edit(pr, argv, dir, state);
    case 'comment':
      pr.comments.push(inputFileOf(argv) ?? '');
      writeGitHub(dir, state);
      return { exitCode: 0 };
    case 'close':
      pr.state = 'CLOSED';
      pr.comments.push(flag(argv, 'comment'));
      writeGitHub(dir, state);
      return { exitCode: 0 };
    default:
      return failure(`fake gh does not know: ${argv.join(' ')}`);
  }
}

function answerAboutLabels(argv: readonly string[], dir: string, state: GitHubState): FakeAnswer {
  const [, action, name = ''] = argv;
  const labels = state.labels ?? [];
  if (action === 'list') {
    const wanted = flag(argv, 'search');
    return json(labels.filter((label) => label.includes(wanted)).map((label) => ({ name: label })));
  }
  if (labels.includes(name)) {
    return failure(`label with name "${name}" already exists`);
  }
  writeGitHub(dir, { ...state, labels: [...labels, name] });
  return { exitCode: 0 };
}

function edit(
  pr: GitHubPullRequest,
  argv: readonly string[],
  dir: string,
  state: GitHubState,
): FakeAnswer {
  const label = flag(argv, 'add-label');
  if (label !== '' && state.labels?.includes(label) !== true) {
    return failure(`'${label}' not found`);
  }
  if (label === '') {
    pr.title = flag(argv, 'title');
    pr.body = inputFileOf(argv) ?? '';
  } else {
    pr.labels = [...new Set([...(pr.labels ?? []), label])];
  }
  writeGitHub(dir, state);
  return { exitCode: 0 };
}

function create(argv: readonly string[], dir: string, state: GitHubState): FakeAnswer {
  const pr = aPullRequest({
    number: state.pullRequests.length + 1,
    branch: flag(argv, 'head'),
    base: flag(argv, 'base'),
    title: flag(argv, 'title'),
    body: inputFileOf(argv) ?? '',
  });
  state.pullRequests.push(pr);
  writeGitHub(dir, state);
  return { exitCode: 0, stdout: `${urlOf(pr, argv)}\n` };
}

function merge(
  pr: GitHubPullRequest,
  argv: readonly string[],
  dir: string,
  state: GitHubState,
): FakeAnswer {
  if (headOf(pr, state) !== flag(argv, 'match-head-commit')) {
    return failure('Head branch was modified. Review and try the merge again.');
  }
  if (pr.mergeable === 'CONFLICTING' || pr.mergeStateStatus === 'BLOCKED') {
    return failure(`Pull request #${String(pr.number)} is not mergeable`);
  }
  pr.state = 'MERGED';
  writeGitHub(dir, state);
  return { exitCode: 0 };
}

/** Only the fields `--json` asks for, as gh does. */
function shown(pr: GitHubPullRequest, argv: readonly string[], state: GitHubState): object {
  const comment = (body: string, viewerDidAuthor: boolean): object => ({ body, viewerDidAuthor });
  const all = {
    ...pr,
    url: urlOf(pr, argv),
    headRefName: pr.branch,
    headRefOid: headOf(pr, state),
    labels: (pr.labels ?? []).map((name) => ({ name })),
    comments: [
      ...(pr.othersComments ?? []).map((body) => comment(body, false)),
      ...pr.comments.map((body) => comment(body, true)),
    ],
  };
  const wanted = flag(argv, 'json').split(',');
  return Object.fromEntries(Object.entries(all).filter(([name]) => wanted.includes(name)));
}

function headOf(pr: GitHubPullRequest, state: GitHubState): string {
  return new Map(Object.entries(state.heads)).get(pr.branch) ?? '';
}

function urlOf(pr: GitHubPullRequest, argv: readonly string[]): string {
  return `https://github.com/${flag(argv, 'repo')}/pull/${String(pr.number)}`;
}

function flag(argv: readonly string[], name: string): string {
  const at = argv.indexOf(`--${name}`);
  return at === -1 ? '' : (argv.at(at + 1) ?? '');
}

function json(value: unknown): FakeAnswer {
  return { exitCode: 0, stdout: `${JSON.stringify(value)}\n` };
}

function failure(message: string): FakeAnswer {
  return { exitCode: 1, stderr: `GraphQL: ${message}\n` };
}

function statePath(dir: string): string {
  return join(dir, 'github.json');
}
