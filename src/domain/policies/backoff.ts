// How long to wait before a failed step runs again (ARCHITECTURE.md §20). Only the shift loop repeats steps.

/** How often a step runs again after a failure that may pass, while every service answers. */
export const MAX_RETURNS = 3;
export const BASE_DELAY_MS = 10_000;
export const MAX_DELAY_MS = 120_000;

/**
 * The wait before try `failedTries + 1`: a random time in the upper half of
 * min(MAX_DELAY_MS, BASE_DELAY_MS * 2^(failedTries - 1)).
 */
export function backoffMs(failedTries: number, random: () => number): number {
  const ceiling = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** (failedTries - 1));
  return Math.floor((ceiling / 2) * (1 + random()));
}
