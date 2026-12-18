import { NightShiftError } from '../../domain/errors.ts';
import { REDACTED, type SecretRedactor } from './secret-redactor.ts';

const SECRET_NAME =
  /token|secret|passw|authorization|credential|cookie|webhook|api[-_]?key|private[-_]?key/i;

const MAX_DEPTH = 12;

interface Place {
  readonly redactor: SecretRedactor;
  /** The objects this value sits in, outermost first. */
  readonly ancestors: readonly object[];
  /** True under a name such as `token`: every string here is a secret. */
  readonly secret: boolean;
}

/**
 * A copy of any value that is safe to log: JSON can hold it, and every string in it, object keys
 * included, is redacted. It never throws, since a log call must not end a task.
 */
export function toLogValue(value: unknown, redactor: SecretRedactor): unknown {
  return convert(value, { redactor, ancestors: [], secret: false });
}

function convert(value: unknown, place: Place): unknown {
  switch (typeof value) {
    case 'string':
      return place.secret ? REDACTED : place.redactor.redact(value);
    case 'number':
      return Number.isFinite(value) ? value : String(value);
    case 'bigint':
      return String(value);
    case 'object':
      return value === null ? null : convertObject(value, place);
    case 'function':
    case 'symbol':
      return `[${typeof value}]`;
    default:
      return value;
  }
}

function convertObject(value: object, place: Place): unknown {
  if (place.ancestors.includes(value)) {
    return '[circular]';
  }
  if (place.ancestors.length >= MAX_DEPTH) {
    return '[too deep]';
  }
  if (ArrayBuffer.isView(value)) {
    return `[${String(value.byteLength)} bytes]`;
  }
  const inside = { ...place, ancestors: [...place.ancestors, value] };
  try {
    return convertContents(value, inside);
  } catch {
    // A getter or a proxy threw. The rest of the event still matters more than this value.
    return '[unreadable]';
  }
}

function convertContents(value: object, inside: Place): unknown {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString();
  }
  if (Array.isArray(value) || value instanceof Set) {
    return Array.from(value as Iterable<unknown>, (item) => convert(item, inside) ?? null);
  }
  if (value instanceof Map) {
    return convertEntries([...(value as Map<unknown, unknown>)], inside);
  }
  return convertEntries(
    value instanceof Error ? errorEntries(value) : Object.entries(value),
    inside,
  );
}

function convertEntries(
  entries: readonly (readonly [unknown, unknown])[],
  inside: Place,
): Readonly<Record<string, unknown>> {
  return Object.fromEntries(
    entries.map(([key, item]) => {
      const name = typeof key === 'string' ? key : `[${typeof key}]`;
      const secret = inside.secret || SECRET_NAME.test(name);
      return [inside.redactor.redact(name), convert(item, { ...inside, secret })];
    }),
  );
}

/** An error's fields are not enumerable, so JSON alone would log `{}`. The stack is left out. */
function errorEntries(error: Error): readonly (readonly [string, unknown])[] {
  const details =
    error instanceof NightShiftError ? { code: error.code, context: error.context } : {};
  return Object.entries({
    name: error.name,
    message: error.message,
    ...details,
    cause: error.cause,
  });
}
