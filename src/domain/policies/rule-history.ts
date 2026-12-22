import type { FixTaskState } from '../model/fix-task.ts';
import type { SonarIssue } from '../model/sonar-issue.ts';
import { TASK_STATUSES, type TaskStatus } from '../model/task-status.ts';
import { truncateUntrusted } from './untrusted-text.ts';

/** Enough to see a pattern, and short enough for one block. */
const MAX_ENTRIES = 8;
const MAX_REASON_CHARS = 200;

/** Their last feedback says why they ended so. For any other status it is of an earlier attempt. */
const HAS_REASON: ReadonlySet<TaskStatus> = new Set<TaskStatus>([
  'NEEDS_HUMAN',
  'RETRYABLE',
  'SKIPPED',
]);

/**
 * How the other issues of the same rule went tonight, so that the same problem gets the same answer. Undefined
 * when this is the first one. It quotes models, so it belongs in an `untrustedBlock`.
 */
export function ruleHistory(
  tasks: readonly FixTaskState[],
  { key, rule }: SonarIssue,
): string | undefined {
  const earlier = tasks.filter(
    ({ issue, status }) => issue.rule === rule && issue.key !== key && status !== 'QUEUED',
  );
  if (earlier.length === 0) {
    return undefined;
  }
  const counts = TASK_STATUSES.map((status) => ({
    status,
    count: earlier.filter((task) => task.status === status).length,
  })).filter(({ count }) => count > 0);
  const total = counts.map(({ status, count }) => `${String(count)} ${status}`).join(', ');
  const latest = earlier
    .toSorted((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))
    .slice(0, MAX_ENTRIES);
  return [`Tonight: ${total}. The latest first:`, ...latest.map(entryFor)].join('\n');
}

function entryFor({ issue, status, attempts, lastFeedback }: FixTaskState): string {
  const reason =
    HAS_REASON.has(status) && lastFeedback !== undefined
      ? truncateUntrusted(lastFeedback, MAX_REASON_CHARS).text
      : undefined;
  const change = reason === undefined ? attempts.at(-1)?.description?.change : undefined;
  return JSON.stringify({
    file: issue.component,
    line: issue.line,
    outcome: status,
    change,
    reason,
  });
}
