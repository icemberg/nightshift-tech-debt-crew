import type { HttpPost, HttpSender } from '../../../src/infrastructure/http/http-client.ts';
import { settle } from './settle.ts';

// Erasable TypeScript only: shift-process.ts runs it with plain node.

/** Records what would be posted. Each error given to `willFail` fails one post, in order. */
export class FakeHttpSender implements HttpSender {
  public readonly posts: HttpPost[] = [];
  private readonly errors: Error[] = [];

  public willFail(...errors: readonly Error[]): void {
    this.errors.push(...errors);
  }

  public post(request: HttpPost): Promise<void> {
    return settle(() => {
      this.posts.push(request);
      const error = this.errors.shift();
      if (error !== undefined) {
        throw error;
      }
    });
  }
}
