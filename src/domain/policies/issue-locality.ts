import type { SonarIssue } from '../model/sonar-issue.ts';
import type { ChangedFile, DiffStats, Hunk } from './fix-limits.ts';
import { canonicalSegments } from './repo-path.ts';

/** How far from the line of the issue a fix may change its file and still count as near it. */
export const MAX_LINES_FROM_ISSUE = 40;

/**
 * Why the fix is not about the issue, or undefined when it is: it must change the file of the issue and,
 * when SonarQube names a line, a line at most MAX_LINES_FROM_ISSUE away from it. The lines are those of the
 * file before the fix, which is the file SonarQube analysed.
 */
export function issueLocalityProblem(
  issue: Pick<SonarIssue, 'component' | 'line'>,
  diff: DiffStats,
): string | undefined {
  const where = JSON.stringify(issue.component);
  const files = diff.files.filter((file) => isFileOf(file, issue.component));
  if (files.length === 0) {
    return `The fix does not change ${where}, where the issue is`;
  }
  const { line } = issue;
  if (line === undefined || files.some((file) => file.hunks.some((h) => isNear(h, line)))) {
    return undefined;
  }
  const limit = String(MAX_LINES_FROM_ISSUE);
  return `The fix does not change ${where} within ${limit} lines of line ${String(line)}, where the issue is`;
}

function isFileOf(file: ChangedFile, component: string): boolean {
  const wanted = canonicalSegments(component).join('/');
  const paths = file.previousPath === undefined ? [file.path] : [file.previousPath, file.path];
  return paths.some((path) => canonicalSegments(path).join('/') === wanted);
}

function isNear(hunk: Hunk, line: number): boolean {
  const first = hunk.oldStart;
  const last = hunk.oldStart + Math.max(hunk.oldCount, 1) - 1;
  const distance = line < first ? first - line : Math.max(line - last, 0);
  return distance <= MAX_LINES_FROM_ISSUE;
}
