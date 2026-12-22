import { NightShiftError } from '../domain/errors.ts';
import { RATE_LIMIT_OUTLASTS_SHIFT } from '../domain/policies/rate-limit.ts';

// The crew is being stopped, its model key is refused, or it can no longer trust or write its own records.
// Going on could repeat finished work, lose count of the spend, or send every task to a human for nothing.
const STOPS_THE_SHIFT = /^(?:INTERRUPTED$|MODEL_KEY_REFUSED$|LEDGER_|RUN_LOG_)/;

/** Errors every later task would meet too, so the night ends with its report and the tasks as they are. */
const ENDS_THE_NIGHT = new Map<string, 'RATE_LIMITED' | 'TESTS_CANNOT_RUN'>([
  [RATE_LIMIT_OUTLASTS_SHIFT, 'RATE_LIMITED'],
  ['MAVEN_OFFLINE_INCOMPLETE', 'TESTS_CANNOT_RUN'],
]);

export function nightEndingOf(error: unknown): 'RATE_LIMITED' | 'TESTS_CANNOT_RUN' | undefined {
  return ENDS_THE_NIGHT.get(codeOf(error));
}

/** True for an error that ends the whole shift, not only the step it came from. */
export function stopsTheShift(error: unknown): boolean {
  return STOPS_THE_SHIFT.test(codeOf(error));
}

export function codeOf(error: unknown): string {
  return error instanceof NightShiftError ? error.code : 'UNEXPECTED_ERROR';
}
