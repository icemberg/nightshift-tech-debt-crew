export const ATTEMPT_OUTCOMES = [
  'IN_PROGRESS',
  'SUCCEEDED',
  'FAILED',
  'REJECTED',
  'ESCALATED',
] as const;

export type AttemptOutcome = (typeof ATTEMPT_OUTCOMES)[number];

/** One Tirion try at fixing an issue. */
export interface Attempt {
  /** 1 for the first try, counting up. */
  readonly number: number;
  readonly startedAt: string;
  readonly outcome: AttemptOutcome;
  readonly feedback?: string | undefined;
  readonly changedFiles: readonly string[];
  /** The commit this attempt made, once it is committed. */
  readonly commitSha?: string | undefined;
}

export function startAttempt(number: number, now: Date): Attempt {
  return Object.freeze({
    number,
    startedAt: now.toISOString(),
    outcome: 'IN_PROGRESS',
    changedFiles: Object.freeze([]),
  });
}
