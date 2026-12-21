import { NightShiftError } from '../domain/errors.ts';

// The crew is being stopped, its model key is refused, or it can no longer trust or write its own records.
// Going on could repeat finished work, lose count of the spend, or send every task to a human for nothing.
const STOPS_THE_SHIFT = /^(?:INTERRUPTED$|MODEL_KEY_REFUSED$|LEDGER_|RUN_LOG_)/;

/** True for an error that ends the whole shift, not only the step it came from. */
export function stopsTheShift(error: unknown): boolean {
  return STOPS_THE_SHIFT.test(codeOf(error));
}

export function codeOf(error: unknown): string {
  return error instanceof NightShiftError ? error.code : 'UNEXPECTED_ERROR';
}
