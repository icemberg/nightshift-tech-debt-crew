import { withBackoff } from '../../domain/policies/backoff.ts';
import type { Clock } from '../../domain/ports/clock.ts';
import type { HttpClient, HttpRequest } from './http-client.ts';

export interface RetryingHttpClientOptions {
  readonly clock: Clock;
  /** Returns a number in [0, 1), like Math.random. */
  readonly random: () => number;
}

/** Decorates any HttpClient with the shared retry rule: only a TransientError is tried again. */
export class RetryingHttpClient implements HttpClient {
  readonly #client: HttpClient;
  readonly #options: RetryingHttpClientOptions;

  public constructor(client: HttpClient, options: RetryingHttpClientOptions) {
    this.#client = client;
    this.#options = options;
  }

  public get(request: HttpRequest): Promise<string> {
    const { clock, random } = this.#options;
    return withBackoff({ clock, random }, () => this.#client.get(request));
  }
}
