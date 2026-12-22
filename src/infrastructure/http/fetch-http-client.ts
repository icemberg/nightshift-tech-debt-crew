import {
  InfrastructureError,
  PermanentError,
  RateLimitedError,
  TransientError,
} from '../../domain/errors.ts';
import { askedWaitMs, DEFAULT_WAIT_MS } from '../../domain/policies/rate-limit.ts';
import { systemErrorCode } from '../system-error.ts';
import type { HttpClient, HttpPost, HttpRequest, HttpSender } from './http-client.ts';

export interface FetchHttpClientOptions {
  readonly timeoutMs?: number | undefined;
  readonly maxBodyBytes?: number | undefined;
  /** The time now, to read a date in `Retry-After`. */
  readonly now?: (() => Date) | undefined;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_BODY_BYTES = 10 * 1024 * 1024;

/** HttpClient and HttpSender over Node's fetch. One try per call. */
export class FetchHttpClient implements HttpClient, HttpSender {
  readonly #timeoutMs: number;
  readonly #maxBodyBytes: number;
  readonly #now: () => Date;

  public constructor(options: FetchHttpClientOptions = {}) {
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.#maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
    this.#now = options.now ?? (() => new Date());
  }

  public get(request: HttpRequest): Promise<string> {
    return this.#send(request, {});
  }

  public async post({ body, ...request }: HttpPost): Promise<void> {
    const headers = { ...request.headers, 'content-type': 'application/json' };
    await this.#send({ ...request, headers }, { method: 'POST', body: JSON.stringify(body) });
  }

  async #send(request: HttpRequest, init: RequestInit): Promise<string> {
    const outgoing = buildRequest(request, init, AbortSignal.timeout(this.#timeoutMs));
    try {
      const response = await fetch(outgoing);
      if (!response.ok) {
        await response.body?.cancel();
        const limit = rateLimit(request.name, response, this.#now());
        throw limit ?? statusError(request.name, response.status);
      }
      return await this.#readBody(request.name, response);
    } catch (error) {
      throw error instanceof InfrastructureError ? error : networkError(request.name, error);
    }
  }

  async #readBody(name: string, response: Response): Promise<string> {
    if (response.body === null) {
      return '';
    }
    const body: AsyncIterable<Uint8Array> = response.body;
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of body) {
      size += chunk.byteLength;
      if (size > this.#maxBodyBytes) {
        throw new PermanentError('HTTP_BODY_TOO_LARGE', `${name}: the response is too large`, {
          context: { request: name, maxBodyBytes: this.#maxBodyBytes },
        });
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
  }
}

function buildRequest(request: HttpRequest, init: RequestInit, signal: AbortSignal): Request {
  try {
    // Redirects are refused: following one could send the token or the data somewhere else.
    return new Request(request.url, {
      ...init,
      headers: { ...request.headers },
      redirect: 'manual',
      signal,
    });
  } catch {
    // The original error quotes the URL or the header, so it must not become the cause.
    const message = `${request.name}: the URL or a header is not valid`;
    throw new PermanentError('HTTP_INVALID_REQUEST', message, {
      context: { request: request.name },
    });
  }
}

/** The rate limit this answer sets, if it sets one. A 403 or 5xx does only when it says when to come back. */
function rateLimit(name: string, response: Response, now: Date): RateLimitedError | undefined {
  const { status, headers } = response;
  const retryAfter = headers.get('retry-after') ?? undefined;
  const reset = headers.get('x-ratelimit-reset') ?? undefined;
  const canBeLimit = status === 403 || status >= 500;
  const waitMs =
    status === 429
      ? (askedWaitMs({ retryAfter, reset }, now) ?? DEFAULT_WAIT_MS)
      : askedWaitMs({ retryAfter: canBeLimit ? retryAfter : undefined, reset: undefined }, now);
  // `sonar.issues` is a request to the service `sonar`.
  const service = name.split('.')[0] ?? name;
  return waitMs === undefined
    ? undefined
    : new RateLimitedError(service, waitMs, { context: { request: name, status } });
}

function statusError(name: string, status: number): InfrastructureError {
  const options = { context: { request: name, status } };
  const message = `${name}: the server answered HTTP ${String(status)}`;
  if (status >= 500) {
    return new TransientError(`HTTP_${String(status)}`, message, options);
  }
  if (status === 401 || status === 403) {
    return new PermanentError('HTTP_AUTH', `${message}; check the token`, options);
  }
  if (status < 400) {
    return new PermanentError('HTTP_REDIRECT', `${message}, a redirect, which is refused`, options);
  }
  return new PermanentError(`HTTP_${String(status)}`, message, options);
}

/** The original error can name the host, which may be part of a secret, so only its code is kept. */
function networkError(name: string, error: unknown): TransientError {
  if (error instanceof Error && error.name === 'TimeoutError') {
    return new TransientError('HTTP_TIMEOUT', `${name}: the request timed out`, {
      context: { request: name },
    });
  }
  // fetch wraps the system error (`ECONNREFUSED`) in one of its own.
  const cause = error instanceof Error ? error.cause : undefined;
  const reason = systemErrorCode(cause) ?? 'unknown reason';
  return new TransientError('HTTP_NETWORK', `${name}: the request failed (${reason})`, {
    context: { request: name, reason },
  });
}
