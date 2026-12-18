import { describe, expect, it } from 'vitest';

import { PermanentError } from '../../../src/domain/errors.ts';
import { toLogValue } from '../../../src/infrastructure/logging/log-value.ts';
import { SecretRedactor } from '../../../src/infrastructure/logging/secret-redactor.ts';

const SECRET = 'correct-horse-battery';

function logged(value: unknown): unknown {
  const converted = toLogValue(value, new SecretRedactor([SECRET]));
  // What the file would hold.
  return converted === undefined ? undefined : JSON.parse(JSON.stringify(converted));
}

describe('toLogValue', () => {
  it('keeps plain data as it is', () => {
    const value = { attempt: 1, files: ['a', 'b'], ok: true, none: null, nested: { usd: 0.25 } };

    expect(logged(value)).toEqual(value);
  });

  it('redacts strings at any depth, and object keys', () => {
    expect(logged({ a: [{ b: `x ${SECRET}` }], [SECRET]: 1 })).toEqual({
      a: [{ b: 'x [redacted]' }],
      '[redacted]': 1,
    });
  });

  it.each(['token', 'SONAR_TOKEN', 'Authorization', 'password', 'apiKey', 'webhookUrl', 'cookie'])(
    'redacts any text under the name %s, but keeps numbers',
    (name) => {
      expect(logged({ [name]: 'anything' })).toEqual({ [name]: '[redacted]' });
      expect(logged({ [name]: { value: ['anything'], count: 3 } })).toEqual({
        [name]: { value: ['[redacted]'], count: 3 },
      });
    },
  );

  it('writes errors with their code, context and causes, redacted', () => {
    const cause = new Error(`refused ${SECRET}`);
    const error = new PermanentError('HTTP_AUTH', 'rejected', { cause, context: { status: 401 } });

    expect(logged({ error })).toEqual({
      error: {
        name: 'PermanentError',
        message: 'rejected',
        code: 'HTTP_AUTH',
        context: { status: 401 },
        cause: { name: 'Error', message: 'refused [redacted]' },
      },
    });
  });

  it.each([
    ['a bigint', 10n, '10'],
    ['NaN', Number.NaN, 'NaN'],
    ['a date', new Date(0), '1970-01-01T00:00:00.000Z'],
    ['an invalid date', new Date(Number.NaN), 'Invalid Date'],
    ['a function', (): void => undefined, '[function]'],
    ['a symbol', Symbol('x'), '[symbol]'],
    ['bytes', Buffer.from('abc'), '[3 bytes]'],
    ['a set', new Set([1, undefined]), [1, null]],
    [
      'a map',
      new Map<unknown, unknown>([
        ['a', 1],
        [2, 'b'],
      ]),
      { a: 1, '[number]': 'b' },
    ],
  ])('turns %s into something JSON can hold', (_label, value, expected) => {
    expect(logged(value)).toEqual(expected);
  });

  it('survives circular, very deep and unreadable values', () => {
    const circular: Record<string, unknown> = { name: 'loop' };
    circular.self = circular;
    let deep: unknown = 'bottom';
    for (let level = 0; level < 50; level += 1) {
      deep = { deep };
    }
    const unreadable = {
      get field(): string {
        throw new Error('no');
      },
    };

    expect(logged(circular)).toEqual({ name: 'loop', self: '[circular]' });
    expect(JSON.stringify(logged(deep))).toContain('[too deep]');
    expect(logged({ unreadable })).toEqual({ unreadable: '[unreadable]' });
  });

  it('logs an object used twice both times: only a loop is circular', () => {
    const shared = { a: 1 };

    expect(logged([shared, shared])).toEqual([shared, shared]);
  });
});
