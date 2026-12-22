/** Logged for each wait a rate limit asks for: `data: { service, waitMs }`. */
export const RATE_LIMIT_WAITING_EVENT = 'rate_limit.waiting';

/** The code of a rate limit that asks for more time than the shift has. */
export const RATE_LIMIT_OUTLASTS_SHIFT = 'RATE_LIMIT_OUTLASTS_SHIFT';

/** The wait for a service that sets a limit but does not say for how long. */
export const DEFAULT_WAIT_MS = 60_000;
/** So that a wait of 0 seconds cannot turn into a busy loop. */
export const MIN_WAIT_MS = 1_000;

const WHOLE_SECONDS = /^\d{1,10}$/;
/** A number this large is a moment in seconds since 1970, not a time to wait. */
const FIRST_MOMENT = 1_000_000_000;

export interface AskedWait {
  /** The header `Retry-After`: seconds, or a date. */
  readonly retryAfter: string | undefined;
  /** The header `X-RateLimit-Reset`: a moment in seconds since 1970, or seconds from now. */
  readonly reset: string | undefined;
}

/** How long the headers ask to wait, `Retry-After` first; undefined when neither says it in a usable way. */
export function askedWaitMs({ retryAfter, reset }: AskedWait, now: Date): number | undefined {
  const waitMs = waitIn(retryAfter, now) ?? waitIn(reset, now);
  return waitMs === undefined ? undefined : Math.max(MIN_WAIT_MS, waitMs);
}

function waitIn(value: string | undefined, now: Date): number | undefined {
  const text = value?.trim() ?? '';
  if (WHOLE_SECONDS.test(text)) {
    const seconds = Number(text);
    return seconds < FIRST_MOMENT ? seconds * 1_000 : seconds * 1_000 - now.getTime();
  }
  // An HTTP date names its month, so a bare or a negative number is none.
  const moment = /[a-z]{3}/i.test(text) ? Date.parse(text) : Number.NaN;
  return Number.isNaN(moment) ? undefined : moment - now.getTime();
}
