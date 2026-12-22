/**
 * The issues that a night handed to a human because of the fix, kept across nights (adapter:
 * FileHandedOverIssues). A person has to decide about them, so no later night pays for the same answer again.
 *
 * - Errors: PermanentError HANDED_OVER_UNREADABLE when the record is damaged. It is never taken for an empty one.
 * - Idempotent: adding an issue again only moves its date.
 * - Timeout: none; the record is local.
 */
export interface HandedOverIssues {
  /** When each issue was handed over the last time, as an ISO date, by issue key. Reads only. */
  all(): Promise<ReadonlyMap<string, string>>;
  add(key: string, at: string): Promise<void>;
}
