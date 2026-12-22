import { InfrastructureError } from '../domain/errors.ts';
import type { FixTaskState } from '../domain/model/fix-task.ts';
import { handOverNote, NEEDS_HUMAN_LABEL } from '../domain/policies/handover-note.ts';
import type { PullRequestHost } from '../domain/ports/pull-request-host.ts';
import type { RunLog } from '../domain/ports/run-log.ts';

// What the crew writes on a pull request for the person who reads it. The work does not depend on it.

export interface PullRequestUpdatePorts {
  readonly runLog: RunLog;
  readonly pullRequests: Pick<PullRequestHost, 'view' | 'commentOnce' | 'addLabel'>;
}

type HandedOver = Pick<
  FixTaskState,
  'issue' | 'status' | 'attempts' | 'pullRequestNumber' | 'lastFeedback'
>;

/**
 * Says on the open pull request of a task that went to a person why it did, and labels it. Does nothing for
 * any other task, and writes the same note only once, so every use case may call it again.
 */
export async function announceHandOver(
  ports: PullRequestUpdatePorts,
  task: HandedOver,
): Promise<void> {
  const { issue, status, attempts, pullRequestNumber: pr, lastFeedback } = task;
  if (status !== 'NEEDS_HUMAN' || pr === undefined) {
    return;
  }
  await updateQuietly(ports, { pr, taskKey: issue.key }, async () => {
    const { state } = await ports.pullRequests.view(pr);
    if (state === 'OPEN') {
      await ports.pullRequests.commentOnce(
        pr,
        handOverNote(issue.key, attempts.length, lastFeedback),
      );
      await ports.pullRequests.addLabel(pr, NEEDS_HUMAN_LABEL);
    }
  });
}

/**
 * Runs an update of the text of a pull request. When the host refuses it, the log says so and the work goes
 * on: a verified fix is no worse for an old title. `describe-prs` can write it later.
 */
export async function updateQuietly(
  { runLog }: Pick<PullRequestUpdatePorts, 'runLog'>,
  { pr, taskKey }: { readonly pr: number; readonly taskKey: string },
  update: () => Promise<unknown>,
): Promise<void> {
  try {
    await update();
  } catch (error) {
    if (!(error instanceof InfrastructureError)) {
      throw error;
    }
    const data = { pr, code: error.code, error };
    await runLog.append({ level: 'warn', event: 'pull_request.not_updated', taskKey, data });
  }
}
