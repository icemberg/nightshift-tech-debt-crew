import type { FixLimitViolation } from './policies/fix-limits.ts';
import type { NoGamingViolation } from './policies/no-gaming-policy.ts';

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

/** A policy or state rule refused something. Never retried: the same input fails the same way. */
export abstract class DomainError extends NightShiftError {}

/** A task event that the transition table does not allow from the task's current status. */
export class IllegalTransitionError extends DomainError {
  public constructor(message: string, context: ErrorContext) {
    super('ILLEGAL_TRANSITION', message, { context });
  }
}

/** A fix whose real diff breaks FixLimits. The fix is rejected, never trimmed. */
export class FixLimitsExceededError extends DomainError {
  public readonly violations: readonly FixLimitViolation[];

  public constructor(violations: readonly FixLimitViolation[]) {
    const copy = Object.freeze([...violations]);
    const details = copy.map((violation) => violation.detail).join('; ');
    super('FIX_LIMITS_EXCEEDED', `Fix rejected by FixLimits: ${details}`, {
      context: { violations: copy },
    });
    this.violations = copy;
  }
}

/** A fix that hides a problem from the checks instead of fixing it (NoGamingPolicy). */
export class FixGamingError extends DomainError {
  public readonly violations: readonly NoGamingViolation[];

  public constructor(violations: readonly NoGamingViolation[]) {
    const copy = Object.freeze([...violations]);
    const details = copy.map((violation) => violation.detail).join('; ');
    super('FIX_GAMING', `Fix rejected by NoGamingPolicy: ${details}`, {
      context: { violations: copy },
    });
    this.violations = copy;
  }
}

/** A push to any branch other than `nightshift/<issue key>`, the default branch above all. */
export class ProtectedBranchError extends DomainError {
  public constructor(branch: string) {
    const message = `Refusing to publish ${JSON.stringify(branch)}: only nightshift/<issue key> branches may be pushed`;
    super('PROTECTED_BRANCH', message, { context: { branch } });
  }
}

/** A task id the ledger does not hold. */
export class TaskNotFoundError extends DomainError {
  public constructor(key: string) {
    super('TASK_NOT_FOUND', `No task for issue ${JSON.stringify(key)} in the ledger`, {
      context: { key },
    });
  }
}

/** A task whose status needs a record (a commit, a pull request) that it does not have. */
export class TaskRecordError extends DomainError {
  public constructor(key: string, status: string, missing: string) {
    super('TASK_RECORD_MISSING', `Task ${key} is ${status} but has no recorded ${missing}`, {
      context: { key, status, missing },
    });
  }
}

/** The branch or the remote does not hold the commit the task recorded for its attempt. */
export class AttemptCommitMismatchError extends DomainError {
  public constructor(key: string, recorded: string, found: string | undefined) {
    const message = `Task ${key} recorded commit ${recorded}, but found ${found ?? 'none'}`;
    super('ATTEMPT_COMMIT_MISMATCH', message, { context: { key, recorded, found } });
  }
}

/** An issue the crew must not work on. */
export class IssueRejectedError extends DomainError {
  public constructor(message: string, context?: ErrorContext) {
    super('ISSUE_REJECTED', message, context === undefined ? {} : { context });
  }
}

/** A truncation budget too small to hold any text next to the truncation marker. */
export class TruncationLimitError extends DomainError {
  public constructor(maxChars: number, minimum: number) {
    const message = `maxChars must be a whole number of at least ${String(minimum)}`;
    super('TRUNCATION_LIMIT_TOO_SMALL', message, { context: { maxChars, minimum } });
  }
}

/** An agent whose run ended without an answer, such as one that called tools until it was stopped. */
export class AgentGaveUpError extends DomainError {
  public constructor(agent: string, cause: unknown) {
    super('AGENT_GAVE_UP', `The ${agent} stopped without an answer`, { cause, context: { agent } });
  }
}

/** Something outside the crew failed: a CLI, an HTTP API, the file system or the config. */
export abstract class InfrastructureError extends NightShiftError {}

/** An outside failure that may pass on a later try (timeout, HTTP 429/5xx, Tirion exit 75). */
export class TransientError extends InfrastructureError {
  public constructor(code: string, message: string, options?: NightShiftErrorOptions) {
    super(code, message, options);
  }
}

/**
 * A service answers, but asks to wait (HTTP 429, `Retry-After`, a rate limit of gh). Not a failure: it is
 * waited out as asked (rateLimitWaiter), without a retry and without counting for the circuit breaker.
 */
export class RateLimitedError extends TransientError {
  public readonly service: string;
  public readonly waitMs: number;

  public constructor(service: string, waitMs: number, options: NightShiftErrorOptions = {}) {
    const seconds = String(Math.ceil(waitMs / 1_000));
    super(
      'RATE_LIMITED',
      `${service} limits the calls, and asks to wait ${seconds} seconds`,
      options,
    );
    this.service = service;
    this.waitMs = waitMs;
  }
}

/** An outside failure that retrying cannot fix (auth, missing binary, invalid config). */
export class PermanentError extends InfrastructureError {
  public constructor(code: string, message: string, options?: NightShiftErrorOptions) {
    super(code, message, options);
  }
}
