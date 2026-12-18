import { InfrastructureError, PermanentError, TransientError } from '../../domain/errors.ts';
import type { HttpClient, HttpRequest } from './http-client.ts';

export interface FetchHttpClientOptions {
  readonly timeoutMs?: number | undefined;
  readonly maxBodyBytes?: number | undefined;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_BODY_BYTES = 10 * 1024 * 1024;

/** HttpClient over Node's fetch. One try per call; RetryingHttpClient adds the retries. */
export class FetchHttpClient implements HttpClient {
  readonly #timeoutMs: number;
  readonly #maxBodyBytes: number;

  public constructor(options: FetchHttpClientOptions = {}) {
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.#maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  }

  public async get(request: HttpRequest): Promise<string> {
    const outgoing = buildRequest(request, AbortSignal.timeout(this.#timeoutMs));
    try {
      const response = await fetch(outgoing);
      if (!response.ok) {
        await response.body?.cancel();
        throw statusError(request.name, response.status);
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

function buildRequest(request: HttpRequest, signal: AbortSignal): Request {
  try {
    // Redirects are refused: following one could send the token or the data somewhere else.
    return new Request(request.url, {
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

function statusError(name: string, status: number): InfrastructureError {
  const options = { context: { request: name, status } };
  const message = `${name}: the server answered HTTP ${String(status)}`;
  if (status === 429 || status >= 500) {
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
  const reason = systemCode(error) ?? 'unknown reason';
  return new TransientError('HTTP_NETWORK', `${name}: the request failed (${reason})`, {
    context: { request: name, reason },
  });
}

/** The system error code (`ECONNREFUSED`) fetch puts on the cause of its own error. */
function systemCode(error: unknown): string | undefined {
  const cause = error instanceof Error ? error.cause : undefined;
  return cause instanceof Error && 'code' in cause && typeof cause.code === 'string'
    ? cause.code
    : undefined;
}
