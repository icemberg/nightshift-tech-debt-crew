import type { z } from 'zod';

import { PermanentError } from '../../domain/errors.ts';
import { parseJson } from '../json/parse-json.ts';

export interface HttpRequest {
  /** What the request is for, e.g. `sonar.issues`. Errors show this, never the URL or headers. */
  readonly name: string;
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>> | undefined;
}

/**
 * HTTP for the adapters (FetchHttpClient, and in a shift RateLimitedHttpClient around it).
 *
 * - Errors: RateLimitedError on HTTP 429, and on HTTP 403 or 5xx with `Retry-After`; TransientError on a
 *   timeout, a network failure or any other HTTP 5xx; PermanentError on HTTP 401/403 (HTTP_AUTH), any other 4xx, a redirect or a body over the size limit. An error never
 *   holds the URL, a header or the body, since any of them can carry a secret.
 * - Idempotent: GET only.
 * - Timeout: one per request, covering the whole body.
 */
export interface HttpClient {
  /** The body of a 2xx response. */
  get(request: HttpRequest): Promise<string>;
}

export interface HttpPost extends HttpRequest {
  /** Sent as JSON. */
  readonly body: unknown;
}

/**
 * Sends something once. Errors and timeout as for HttpClient. Not idempotent: after a TransientError the server may
 * have it already, so the caller decides whether to send it again.
 */
export interface HttpSender {
  post(request: HttpPost): Promise<void>;
}

/**
 * Gets and validates a JSON response.
 *
 * @throws PermanentError INVALID_RESPONSE when the body is not JSON of this shape.
 */
export async function getJson<T>(
  client: HttpClient,
  request: HttpRequest,
  schema: z.ZodType<T>,
): Promise<T> {
  const parsed = parseJson(await client.get(request), schema);
  if (!parsed.ok) {
    throw new PermanentError(
      'INVALID_RESPONSE',
      `${request.name}: the response cannot be used, ${parsed.problem}`,
      { context: { request: request.name } },
    );
  }
  return parsed.value;
}
