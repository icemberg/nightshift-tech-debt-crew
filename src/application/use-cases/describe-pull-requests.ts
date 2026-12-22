import { FixTask } from '../../domain/model/fix-task.ts';
import { handOverNote, NEEDS_HUMAN_LABEL } from '../../domain/policies/handover-note.ts';
import type { NoGamingPolicy } from '../../domain/policies/no-gaming-policy.ts';
import {
  pullRequestText,
  type PullRequestText,
  type SonarProject,
} from '../../domain/policies/pull-request-text.ts';
import type { PullRequestHost, PullRequestView } from '../../domain/ports/pull-request-host.ts';
import type { TaskLedger } from '../../domain/ports/task-ledger.ts';
import type { RecordedFix, Workspace } from '../../domain/ports/workspace.ts';

export interface DescribePullRequestsPorts {
  readonly ledger: Pick<TaskLedger, 'all'>;
  readonly workspace: Pick<Workspace, 'recordedFix'>;
  readonly pullRequests: Pick<PullRequestHost, 'view' | 'describe' | 'commentOnce' | 'addLabel'>;
}

export interface DescribePullRequestsOptions {
  readonly project: SonarProject;
  readonly noGaming: NoGamingPolicy;
}

/** What is to change on one pull request, or was changed. */
export interface PullRequestChange {
  readonly pr: number;
  readonly key: string;
  readonly title?: { readonly from: string; readonly to: string };
  readonly body: boolean;
  /** The note for a person, and the label, of an issue the crew handed over. */
  readonly comment: boolean;
  readonly label: boolean;
  /** The fix changed what a test expects, so the body asks for a careful review. */
  readonly changesExpectedValues: boolean;
  /** Why the pull request is left alone. */
  readonly skipped?: string;
}

interface Plan {
  readonly change: PullRequestChange;
  readonly text?: PullRequestText;
}

const NOTHING = {
  body: false,
  comment: false,
  label: false,
  changesExpectedValues: false,
} as const;

/**
 * Gives the pull requests a night opened the text the crew writes today, and marks the ones handed to a
 * person. Only the crew's own, open pull requests, at a commit the ledger recorded. Without `apply` it
 * writes nothing. Idempotent: a second run finds nothing to change.
 */
export class DescribePullRequests {
  readonly #ports: DescribePullRequestsPorts;
  readonly #options: DescribePullRequestsOptions;

  public constructor(ports: DescribePullRequestsPorts, options: DescribePullRequestsOptions) {
    this.#ports = ports;
    this.#options = options;
  }

  public async execute(input: { readonly apply: boolean }): Promise<readonly PullRequestChange[]> {
    const tasks = (await this.#ports.ledger.all())
      .filter((task) => task.pullRequestNumber !== undefined)
      .map((task) => FixTask.restore(task))
      .sort((left, right) => left.pullRequest - right.pullRequest);
    const changes: PullRequestChange[] = [];
    for (const task of tasks) {
      const plan = await this.#plan(task);
      if (input.apply) {
        await this.#apply(task, plan);
      }
      changes.push(plan.change);
    }
    return Object.freeze(changes);
  }

  async #plan(task: FixTask): Promise<Plan> {
    const { key, pullRequest: pr } = task;
    const view = await this.#ports.pullRequests.view(pr);
    const attempt = task.attempts.find(({ commitSha }) => commitSha === view.headSha);
    const problem = problemOf(task, view, attempt !== undefined);
    const fix =
      problem === undefined ? await this.#ports.workspace.recordedFix(view.headSha) : undefined;
    if (fix === undefined) {
      const skipped = problem ?? 'the clone of the target does not hold its commit';
      return { change: Object.freeze({ pr, key, ...NOTHING, skipped }) };
    }
    const { issue } = task;
    const { project } = this.#options;
    const changesExpectedValues = this.#changesExpectedValues(issue.component, fix);
    const facts = { issue, description: attempt?.description, diff: fix.diff, project };
    const text = pullRequestText({ ...facts, changesExpectedValues });
    return { change: changeOf(task, view, text, changesExpectedValues), text };
  }

  #changesExpectedValues(issuePath: string, { diff, testFileTexts }: RecordedFix): boolean {
    const violations = this.#options.noGaming.check(diff, { issuePath, testFileTexts });
    return violations.some(({ rule }) => rule === 'ASSERTION_VALUE_CHANGED');
  }

  async #apply(task: FixTask, { change, text }: Plan): Promise<void> {
    const { pullRequests } = this.#ports;
    if (text !== undefined && (change.title !== undefined || change.body)) {
      await pullRequests.describe(change.pr, text);
    }
    if (change.comment) {
      await pullRequests.commentOnce(change.pr, noteOf(task));
    }
    if (change.label) {
      await pullRequests.addLabel(change.pr, NEEDS_HUMAN_LABEL);
    }
  }
}

/** Why a pull request is not the crew's to change, or is out of date. */
function problemOf(task: FixTask, view: PullRequestView, isRecorded: boolean): string | undefined {
  if (view.isFromFork || view.branch !== task.branch) {
    return 'it is not from the branch of the crew';
  }
  if (view.state !== 'OPEN') {
    return 'it is no longer open';
  }
  return isRecorded ? undefined : 'it ends in a commit that this night did not record';
}

function changeOf(
  task: FixTask,
  view: PullRequestView,
  { title, body }: PullRequestText,
  changesExpectedValues: boolean,
): PullRequestChange {
  const isHandedOver = task.status === 'NEEDS_HUMAN';
  const { marker } = noteOf(task);
  return Object.freeze({
    pr: view.number,
    key: task.key,
    ...(view.title === title ? {} : { title: { from: view.title, to: title } }),
    body: view.body !== body,
    comment: isHandedOver && !view.ownComments.some((comment) => comment.includes(marker)),
    label: isHandedOver && !view.labels.includes(NEEDS_HUMAN_LABEL.name),
    changesExpectedValues,
  });
}

function noteOf(task: FixTask): ReturnType<typeof handOverNote> {
  return handOverNote(task.key, task.attempts.length, task.lastFeedback);
}
