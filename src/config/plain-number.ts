export const WHOLE_NUMBER = /^\d+$/;

/**
 * True for whole digits with at most one decimal point, e.g. 2 or 1.5. Split instead of one regex with
 * a nested optional group, which would risk catastrophic backtracking.
 */
export function isPlainDecimal(value: string): boolean {
  const parts = value.split('.');
  return parts.length <= 2 && parts.every((part) => WHOLE_NUMBER.test(part));
}
