import type { WaitAsAsked } from '../../application/rate-limits.ts';
import type { HttpClient, HttpRequest } from './http-client.ts';

/** Decorates any HttpClient: a request that meets a rate limit is sent again after the wait it asks for. */
export class RateLimitedHttpClient implements HttpClient {
  readonly #client: HttpClient;
  readonly #waitAsAsked: WaitAsAsked;

  public constructor(client: HttpClient, waitAsAsked: WaitAsAsked) {
    this.#client = client;
    this.#waitAsAsked = waitAsAsked;
  }

  public get(request: HttpRequest): Promise<string> {
    return this.#waitAsAsked(() => this.#client.get(request));
  }
}
