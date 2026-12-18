export type RunLevel = 'debug' | 'info' | 'warn' | 'error';

/** One event as the caller writes it. `data` is structured and never holds a secret. */
export interface RunEventInput {
  readonly level: RunLevel;
  /** A stable name, e.g. `fix.started`. */
  readonly event: string;
  readonly taskKey?: string | undefined;
  readonly data: Readonly<Record<string, unknown>>;
}

/** A logged event: the input stamped with the Clock's time as an ISO string. */
export interface RunEvent extends RunEventInput {
  readonly ts: string;
}

/**
 * The structured run log of the night (adapter: JsonlRunLog). The only way to log (AGENTS.md).
 *
 * - Errors: PermanentError when the log cannot be written or read back.
 * - Not idempotent: `append` always adds, so a replayed step may log an event twice; readers count
 *   tasks from the ledger, not from the log.
 * - Timeout: none; the log is local.
 */
export interface RunLog {
  append(event: RunEventInput): Promise<void>;
  /** Every event, in the order it was appended. */
  readAll(): Promise<readonly RunEvent[]>;
}
