/** SHA-1 or SHA-256, in full. */
const FULL_COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** True for a full commit id: never a branch, a short id, a path or an option of git. */
export function isFullCommitId(text: string): boolean {
  return FULL_COMMIT_ID.test(text);
}
