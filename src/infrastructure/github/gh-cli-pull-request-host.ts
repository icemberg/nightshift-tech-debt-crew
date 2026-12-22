import { z } from 'zod';

import { PermanentError, TransientError } from '../../domain/errors.ts';
import { isSameCommit } from '../../domain/policies/gate-result.ts';
import type {
  Label,
  MarkedComment,
  PullRequest,
  PullRequestDraft,
  PullRequestHost,
  PullRequestView,
} from '../../domain/ports/pull-request-host.ts';
import { parseJson } from '../json/parse-json.ts';
import type { CommandRunner, ProcessResult } from '../process/process-runner.ts';
import { withTempFile } from '../process/temp-file.ts';
import { GhCli, ghFailure, type GhCliOptions } from './gh-cli.ts';

const CREATED_URL = /^https:\/\/\S+\/pull\/(\d+)$/;

const pullRequestSchema = z.object({
  number: z.int().positive(),
  url: z.string(),
  state: z.enum(['OPEN', 'CLOSED', 'MERGED']),
});

const listSchema = z.array(pullRequestSchema.extend({ isCrossRepository: z.boolean() }));

const detailsSchema = pullRequestSchema.extend({
  headRefOid: z.string(),
  mergeable: z.string(),
  mergeStateStatus: z.string(),
});

const viewSchema = pullRequestSchema.extend({
  headRefName: z.string(),
  headRefOid: z.string(),
  isCrossRepository: z.boolean(),
  title: z.string(),
  body: z.string(),
  labels: z.array(z.object({ name: z.string() })),
  comments: z.array(z.object({ body: z.string(), viewerDidAuthor: z.boolean() })),
});

const labelsSchema = z.array(z.object({ name: z.string() }));

type PullRequestDetails = z.infer<typeof detailsSchema>;

// GitHub's words for a pull request that the rules of its base branch hold back.
const BLOCKED_STATES: ReadonlySet<string> = new Set(['BLOCKED', 'BEHIND', 'DRAFT']);

export interface GhCliPullRequestHostOptions extends GhCliOptions {
  /** The target repository as `owner/repo`. */
  readonly repoSlug: string;
}

/**
 * Pull requests through the gh command line and its own stored login. A merge is checked by reading
 * the pull request again: only GitHub saying MERGED counts, never gh's exit code.
 */
export class GhCliPullRequestHost implements PullRequestHost {
  readonly #gh: GhCli;
  readonly #repo: readonly string[];

  public constructor(runner: CommandRunner, options: GhCliPullRequestHostOptions) {
    this.#gh = new GhCli(runner, options);
    this.#repo = ['--repo', options.repoSlug];
  }

  public findOpen(branch: string): Promise<PullRequest | undefined> {
    return this.#firstOpen(['--head', branch]);
  }

  public async findOrOpen(draft: PullRequestDraft): Promise<PullRequest> {
    const refs = ['--head', draft.branch, '--base', draft.base];
    return (await this.#firstOpen(refs)) ?? (await this.#open(draft));
  }

  public async view(pr: number): Promise<PullRequestView> {
    const found = await this.#show(pr, viewSchema);
    const { number, url, state, headRefName, headRefOid, isCrossRepository, title } = found;
    return Object.freeze({
      ...{ number, url, state, title },
      branch: headRefName,
      headSha: headRefOid,
      isFromFork: isCrossRepository,
      body: asWritten(found.body),
      labels: found.labels.map(({ name }) => name),
      ownComments: found.comments
        .filter(({ viewerDidAuthor }) => viewerDidAuthor)
        .map(({ body }) => asWritten(body)),
    });
  }

  public async describe(
    pr: number,
    { title, body }: Pick<PullRequestDraft, 'title' | 'body'>,
  ): Promise<boolean> {
    const now = await this.view(pr);
    if (now.title === title && now.body === asWritten(body)) {
      return false;
    }
    await withTempFile('body.md', body, (path) =>
      this.#gh.output([
        ...['pr', 'edit', String(pr), ...this.#repo],
        ...['--title', title, '--body-file', path],
      ]),
    );
    return true;
  }

  public async commentOnce(pr: number, { marker, text }: MarkedComment): Promise<boolean> {
    const { ownComments } = await this.view(pr);
    if (ownComments.some((comment) => comment.includes(marker))) {
      return false;
    }
    await withTempFile('comment.md', text, (path) =>
      this.#gh.output(['pr', 'comment', String(pr), ...this.#repo, '--body-file', path]),
    );
    return true;
  }

  public async addLabel(pr: number, label: Label): Promise<boolean> {
    const { labels } = await this.view(pr);
    if (labels.includes(label.name)) {
      return false;
    }
    await this.#ensureLabel(label);
    await this.#gh.output(['pr', 'edit', String(pr), ...this.#repo, '--add-label', label.name]);
    return true;
  }

  public async merge(pr: number, sha: string): Promise<void> {
    const before = await this.#details(pr);
    if (before.state === 'MERGED') {
      return;
    }
    refuseUnmergeable(before, sha);
    // Never --admin or --auto: they would pass by the rules of the base branch, or merge later.
    const args = ['pr', 'merge', String(pr), ...this.#repo, '--merge', '--match-head-commit', sha];
    const result = await this.#gh.attempt(args);
    const after = await this.#details(pr);
    if (after.state !== 'MERGED') {
      refuseUnmergeable(after, sha);
      throw mergeFailure(args, result, after);
    }
  }

  public async close(pr: number, note: string): Promise<void> {
    const { state } = await this.#details(pr);
    if (state === 'MERGED') {
      throw new PermanentError('PR_MERGED', `Pull request #${String(pr)} is already merged`);
    }
    if (state === 'OPEN') {
      await this.#gh.output(['pr', 'close', String(pr), ...this.#repo, '--comment', note]);
    }
  }

  /** A pull request from a fork can have the same branch name, but it is not the crew's. */
  async #firstOpen(refs: readonly string[]): Promise<PullRequest | undefined> {
    const filter = [...refs, '--state', 'open', '--limit', '100'];
    const fields = ['--json', 'number,url,state,isCrossRepository'];
    const args = ['pr', 'list', ...this.#repo, ...filter, ...fields];
    const found = parsed(await this.#gh.output(args), listSchema);
    const own = found.find((pr) => !pr.isCrossRepository);
    return own === undefined
      ? undefined
      : Object.freeze({ number: own.number, url: own.url, state: own.state });
  }

  async #open({ branch, base, title, body }: PullRequestDraft): Promise<PullRequest> {
    const output = await withTempFile('body.md', body, (path) => {
      const refs = ['--head', branch, '--base', base];
      const text = ['--title', title, '--body-file', path];
      return this.#gh.output(['pr', 'create', ...this.#repo, ...refs, ...text]);
    });
    const url = output.trim().split('\n').at(-1)?.trim() ?? '';
    const number = CREATED_URL.exec(url)?.[1];
    if (number === undefined) {
      throw invalidResponse('gh pr create did not print the address of the pull request');
    }
    return Object.freeze({ number: Number(number), url, state: 'OPEN' });
  }

  #details(pr: number): Promise<PullRequestDetails> {
    return this.#show(pr, detailsSchema);
  }

  /** The fields of the schema, read from the pull request. */
  async #show<T extends z.ZodRawShape>(
    pr: number,
    schema: z.ZodObject<T>,
  ): Promise<z.infer<z.ZodObject<T>>> {
    const fields = Object.keys(schema.shape).join(',');
    const args = ['pr', 'view', String(pr), ...this.#repo, '--json', fields];
    return parsed(await this.#gh.output(args), schema);
  }

  /** Never changes a label the repository has: its colour is the owner's choice. */
  async #ensureLabel({ name, color, description }: Label): Promise<void> {
    const search = ['--search', name, '--json', 'name', '--limit', '100'];
    const found = await this.#gh.output(['label', 'list', ...this.#repo, ...search]);
    if (parsed(found, labelsSchema).some((label) => label.name === name)) {
      return;
    }
    const look = ['--color', color, '--description', description];
    await this.#gh.output(['label', 'create', name, ...this.#repo, ...look]);
  }
}

/** GitHub gives a text back with other line ends, and may drop the last blank lines. */
function asWritten(text: string): string {
  return text.replaceAll('\r\n', '\n').trimEnd();
}

/** Throws when GitHub already says that this pull request, or this commit, cannot be merged. */
function refuseUnmergeable(pr: PullRequestDetails, sha: string): void {
  const name = `Pull request #${String(pr.number)}`;
  if (pr.state === 'CLOSED') {
    throw new PermanentError('PR_CLOSED', `${name} is closed`);
  }
  if (!isSameCommit(pr.headRefOid, sha)) {
    throw new PermanentError('HEAD_MOVED', `${name} no longer ends in the verified commit`, {
      context: { verified: sha, found: pr.headRefOid },
    });
  }
  if (pr.mergeable === 'CONFLICTING') {
    throw new PermanentError('MERGE_CONFLICT', `${name} conflicts with its base branch`);
  }
  if (BLOCKED_STATES.has(pr.mergeStateStatus)) {
    throw new PermanentError('MERGE_BLOCKED', `The rules of the base branch block ${name}`);
  }
}

/** Why a pull request is still open after the merge, when its own state does not say. */
function mergeFailure(
  args: readonly string[],
  result: ProcessResult,
  after: PullRequestDetails,
): Error {
  const name = `Pull request #${String(after.number)}`;
  if (result.exitCode === 0) {
    // A merge queue takes the pull request and merges it later, if at all.
    return new PermanentError('MERGE_BLOCKED', `${name} is still open after gh merged it`);
  }
  const failure = ghFailure(args, result);
  if (failure.code === 'GH_FAILED' && after.mergeable === 'UNKNOWN') {
    const message = `GitHub has not worked out yet whether ${name} can be merged`;
    return new TransientError('MERGE_STATE_UNKNOWN', message, { cause: failure });
  }
  return failure;
}

function parsed<T>(text: string, schema: z.ZodType<T>): T {
  const result = parseJson(text, schema);
  if (!result.ok) {
    throw invalidResponse(`Cannot read what gh answered: ${result.problem}`);
  }
  return result.value;
}

function invalidResponse(message: string): PermanentError {
  return new PermanentError('INVALID_RESPONSE', message);
}
