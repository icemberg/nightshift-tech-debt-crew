import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { parseJson } from '../../../src/infrastructure/json/parse-json.ts';

const SCHEMA = z.object({ issues: z.array(z.object({ key: z.string() })) });

describe('parseJson', () => {
  it('returns the validated value', () => {
    expect(parseJson('{"issues":[{"key":"AX-1"}]}', SCHEMA)).toEqual({
      ok: true,
      value: { issues: [{ key: 'AX-1' }] },
    });
  });

  it('names the wrong fields, not their values', () => {
    const parsed = parseJson('{"issues":[{"key":12345}]}', SCHEMA);

    expect(parsed).toEqual({
      ok: false,
      problem: 'it has the wrong shape (issues.0.key: invalid_type)',
    });
  });

  it('says when the whole value is wrong', () => {
    expect(parseJson('[]', SCHEMA)).toMatchObject({
      problem: 'it has the wrong shape ((root): invalid_type)',
    });
  });

  it.each(['', '{', 'secret text'])('reports %j as not JSON, without quoting it', (text) => {
    expect(parseJson(text, SCHEMA)).toEqual({ ok: false, problem: 'it is not valid JSON' });
  });
});
