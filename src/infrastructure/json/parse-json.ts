import type { z } from 'zod';

export type JsonParse<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly problem: string };

/**
 * Parses outside JSON and checks its shape. `problem` names the fields that are wrong but never their
 * values, so it is safe in an error message; the parser's own errors quote the text.
 */
export function parseJson<T>(text: string, schema: z.ZodType<T>): JsonParse<T> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, problem: 'it is not valid JSON' };
  }
  const result = schema.safeParse(value);
  if (result.success) {
    return { ok: true, value: result.data };
  }
  const fields = result.error.issues.map(
    (issue) => `${issue.path.map(String).join('.') || '(root)'}: ${issue.code}`,
  );
  return { ok: false, problem: `it has the wrong shape (${fields.join(', ')})` };
}
