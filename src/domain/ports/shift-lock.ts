/** The shift that holds the lock. */
export interface RunningShift {
  readonly night: string;
  readonly pid: number;
  /** When it took the lock, as an ISO date. */
  readonly since: string;
}

/** What a shift that a crash cut short may have left running, so that it can be ended first. */
export interface Leftovers {
  /** The markers of the fixer's runs: a text that only the command line of that run holds. */
  readonly fixerRuns: readonly string[];
  /** The names of the containers the tests run in. */
  readonly containers: readonly string[];
}

export type LockAttempt =
  | { readonly kind: 'ACQUIRED'; readonly leftovers: Leftovers }
  | { readonly kind: 'REFUSED'; readonly running: RunningShift };

/** STOPPED: the shift has let go of the lock. NO_ANSWER: one runs, but it did not do so in time. */
export type StopAnswer = 'STOPPED' | 'NOT_RUNNING' | 'NO_ANSWER';

/** Where the fixer notes a run before it starts, so that a crash cannot hide it. */
export interface FixerRuns {
  noteFixerRun(marker: string): Promise<void>;
  /** Call it once the run has ended for certain. */
  forgetFixerRun(marker: string): Promise<void>;
}

/**
 * Lets one shift run at a time on one STATE_DIR, and lets another process ask it to stop (adapter:
 * FileShiftLock).
 *
 * - A crash frees the lock by itself. What is still noted then, or at a release, goes to the next one that
 *   takes it.
 * - Errors: PermanentError SHIFT_LOCK_CORRUPT when nobody can tell whether a shift runs, and
 *   SHIFT_LOCK_NOT_HELD when a run is noted without the lock.
 * - Idempotent: `release` and `forgetContainers` may be called again, and do nothing without the lock.
 * - Timeout: `askToStop` waits 2 minutes for the shift to let go.
 */
export interface ShiftLock extends FixerRuns {
  /** `onStopAsked` is called when another process asks this shift to stop. */
  acquire(night: string, onStopAsked: () => void): Promise<LockAttempt>;
  /** The shift that runs now. Reads only. */
  running(): Promise<RunningShift | undefined>;
  askToStop(): Promise<StopAnswer>;
  /** Call it once no container is left for certain. They are noted from the moment the lock is taken. */
  forgetContainers(): Promise<void>;
  release(): Promise<void>;
}
