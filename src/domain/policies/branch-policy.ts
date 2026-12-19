import { ProtectedBranchError } from '../errors.ts';

/** Every branch the crew creates, commits to or pushes starts with this. */
export const BRANCH_PREFIX = 'nightshift/';

// Issue keys become part of a git branch name, so only a safe character set is accepted.
const SAFE_ISSUE_KEY = /^[\w-]+$/;

/** True when the key holds only letters, digits, `-` and `_`, so it is safe in a branch name. */
export function isSafeIssueKey(key: string): boolean {
  return SAFE_ISSUE_KEY.test(key);
}

/** The crew's one branch for an issue, the same on every night. */
export function branchFor(issueKey: string): string {
  return `${BRANCH_PREFIX}${issueKey}`;
}

/**
 * Allow-list for pushing: only `nightshift/<safe issue key>`, and never the default branch. Anything
 * else is refused, whatever its spelling (`main`, `MAIN`, `refs/heads/main`, `origin/main`, ...).
 */
export function isPublishable(branch: string, defaultBranch: string): boolean {
  if (!branch.startsWith(BRANCH_PREFIX)) {
    return false;
  }
  const key = branch.slice(BRANCH_PREFIX.length);
  return isSafeIssueKey(key) && branch.toLowerCase() !== defaultBranch.trim().toLowerCase();
}

/** @throws ProtectedBranchError when the branch is not publishable (see isPublishable). */
export function assertPublishable(branch: string, defaultBranch: string): void {
  if (!isPublishable(branch, defaultBranch)) {
    throw new ProtectedBranchError(branch);
  }
}
