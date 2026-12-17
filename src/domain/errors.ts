/** Structured, non-secret data that explains an error. Never put secret values here. */
export type ErrorContext = Readonly<Record<string, unknown>>;

export interface NightShiftErrorOptions {
  readonly cause?: unknown;
  readonly context?: ErrorContext;
}

/**
 * Root of every error the crew throws (ARCHITECTURE.md §20). `code` is stable, so callers match on
 * it, never on the message.
 */
export abstract class NightShiftError extends Error {
  public readonly code: string;
  public readonly context: ErrorContext;

  protected constructor(code: string, message: string, options: NightShiftErrorOptions = {}) {
    super(message, { cause: options.cause });
    this.name = new.target.name;
    this.code = code;
    this.context = Object.freeze({ ...options.context });
  }
}

/** Something outside the crew failed: a CLI, an HTTP API, the file system or the config. */
export abstract class InfrastructureError extends NightShiftError {}

/** An outside failure that retrying cannot fix (auth, missing binary, invalid config). */
export class PermanentError extends InfrastructureError {
  public constructor(code: string, message: string, options?: NightShiftErrorOptions) {
    super(code, message, options);
  }
}
