import { inspect } from 'node:util';

/** All an error can show in a log or on a console: message, stack, fields and every cause. */
export function everythingShownBy(error: unknown): string {
  return [String(error), inspect(error, { depth: Infinity }), JSON.stringify(error)].join('\n');
}
