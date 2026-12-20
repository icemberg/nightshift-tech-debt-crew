import { retryTransient } from '../application/retry.ts';
import { InfrastructureError, PermanentError, TransientError } from '../domain/errors.ts';
import { MAX_DELAY_MS, MAX_TRIES } from '../domain/policies/backoff.ts';
import type { Clock } from '../domain/ports/clock.ts';
import type { RunLog } from '../domain/ports/run-log.ts';
import {
  costInrOf,
  headerOf,
  isServed,
  matchOf,
  RATE_LIMITED_STATUS,
  rateLimitWaitMs,
  refusalDetails,
  refusalError,
  type Answer,
} from './aicredits-answer.ts';
import { MODEL_RATE_LIMITED, type ModelCalls } from './model-calls.ts';

/** Longest time of one try, its whole answer included. aicredits waits as long for the vendor behind it. */
const TIMEOUT_MS = 120_000;

// The request never left this machine, so nobody can charge for it.
const NEVER_SENT: ReadonlySet<unknown> = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
]);

export interface AicreditsFetchOptions {
  /** The vendor:model id, as the settings name it. */
  readonly model: string;
  readonly clock: Clock;
  readonly random: () => number;
  readonly runLog: RunLog;
  readonly calls: ModelCalls;
  /** SHIFT_END_TIME: no pause goes past it. */
  readonly endsAt: Date;
  /** Replaces the global fetch in tests. */
  readonly fetch?: typeof fetch | undefined;
}

/**
 * The fetch under Omega's client for aicredits. Omega keeps only the status and the text of a failed call, so
 * the headers are read here, and with them every rule for its errors (ARCHITECTURE.md §20). A pause happens
 * inside the call: the agent's run stays open, so the same task goes on and no other shift takes it over.
 */
export function aicreditsFetch(options: AicreditsFetchOptions): typeof fetch {
  return (input, init) => new AicreditsCall(options, input, init ?? {}).send();
}

/** One model call with all its tries. */
class AicreditsCall {
  readonly #options: AicreditsFetchOptions;
  readonly #input: Parameters<typeof fetch>[0];
  readonly #init: RequestInit;
  #unansweredTries = 0;
  #served = false;
  #costInr: number | undefined;

  public constructor(
    options: AicreditsFetchOptions,
    input: Parameters<typeof fetch>[0],
    init: RequestInit,
  ) {
    this.#options = options;
    this.#input = input;
    this.#init = init;
  }

  public async send(): Promise<Response> {
    const { calls } = this.#options;
    const step = { name: 'model.call', taskKey: calls.taskKey };
    try {
      const { status, body } = await retryTransient(this.#options, step, () => this.#answer());
      this.#report(undefined);
      return new Response(body, { status, headers: { 'content-type': 'application/json' } });
    } catch (error) {
      if (error instanceof InfrastructureError) {
        this.#report(error);
      }
      throw error;
    }
  }

  #report(error: InfrastructureError | undefined): void {
    this.#options.calls.report({
      error,
      costInr: this.#costInr,
      served: this.#served,
      unansweredTries: this.#unansweredTries,
    });
  }

  /** A usable answer, after every wait a rate limit asks for. Those waits are not failed tries. */
  async #answer(): Promise<Answer> {
    let triesAfterEnd = 0;
    for (;;) {
      const answer = await this.#try();
      if (isServed(answer)) {
        return this.#checked(answer);
      }
      const requestId = headerOf(answer, 'x-request-id');
      await this.#log('error', 'model.error', { ...refusalDetails(answer), requestId });
      if (answer.status !== RATE_LIMITED_STATUS) {
        throw refusalError(answer.status, this.#options.model);
      }
      triesAfterEnd += this.#msLeft() <= 0 ? 1 : 0;
      await this.#waitForLimit(rateLimitWaitMs(answer), requestId, triesAfterEnd);
    }
  }

  async #try(): Promise<Answer> {
    const { fetch: send = fetch } = this.#options;
    const limit = AbortSignal.timeout(TIMEOUT_MS);
    const { signal: cancelled } = this.#init;
    const signal = cancelled ? AbortSignal.any([cancelled, limit]) : limit;
    try {
      // Redirects are refused: following one would send the key somewhere else.
      const response = await send(this.#input, { ...this.#init, redirect: 'manual', signal });
      return { status: response.status, headers: response.headers, body: await response.text() };
    } catch (error) {
      throw cancelled?.aborted === true ? error : await this.#unanswered(error);
    }
  }

  /** The original error can quote the request, so only its code is kept. */
  async #unanswered(error: unknown): Promise<TransientError> {
    const { model } = this.#options;
    const cause = error instanceof Error ? error.cause : undefined;
    const reason = cause instanceof Error && 'code' in cause ? cause.code : undefined;
    this.#unansweredTries += NEVER_SENT.has(reason) ? 0 : 1;
    const isTimeout = error instanceof Error && error.name === 'TimeoutError';
    const code = isTimeout ? 'MODEL_TIMEOUT' : 'MODEL_NETWORK';
    const message = isTimeout
      ? `aicredits gave no whole answer within ${String(TIMEOUT_MS / 1_000)} seconds`
      : `aicredits could not be reached (${typeof reason === 'string' ? reason : 'unknown reason'})`;
    await this.#log('error', 'model.error', { code, reason });
    return new TransientError(code, message, { context: { model, reason } });
  }

  async #waitForLimit(
    waitMs: number,
    requestId: string | undefined,
    triesAfterEnd: number,
  ): Promise<void> {
    const { clock, model } = this.#options;
    const isPause = waitMs > MAX_DELAY_MS;
    if ((isPause && waitMs > this.#msLeft()) || triesAfterEnd >= MAX_TRIES) {
      const message = `aicredits limits the calls, and asks to wait ${String(waitMs / 1_000)} seconds`;
      throw new PermanentError(MODEL_RATE_LIMITED, message, { context: { model, waitMs } });
    }
    if (isPause) {
      await this.#log('warn', 'shift.paused', { waitMs, requestId });
    } else {
      const data = { step: 'model.call', code: MODEL_RATE_LIMITED, delayMs: waitMs };
      await this.#log('warn', 'retry.scheduled', data);
    }
    await clock.wait(waitMs);
  }

  /** Refuses the answer of another model, and logs what else aicredits changed on its own. */
  async #checked(answer: Answer): Promise<Answer> {
    const { model } = this.#options;
    this.#served = true;
    this.#costInr = costInrOf(answer);
    const requestId = headerOf(answer, 'x-request-id');
    const changes = headerOf(answer, 'x-aicredits-request-healed');
    if (changes !== undefined) {
      await this.#log('warn', 'model.request_healed', { changes, requestId });
    }
    const modelUsed = headerOf(answer, 'x-model-used');
    const match = matchOf(answer, model);
    if (match === 'DIFFERS') {
      await this.#log('warn', 'model.name_differs', { modelUsed, requestId });
    }
    if (match === 'SWAPPED') {
      const code = 'MODEL_SWAPPED';
      const { status } = answer;
      await this.#log('error', 'model.error', { status, code, modelUsed, requestId });
      const message = `aicredits gave the call for ${model} to another model`;
      throw new PermanentError(code, message, { context: { model } });
    }
    return answer;
  }

  #msLeft(): number {
    const { clock, endsAt } = this.#options;
    return endsAt.getTime() - clock.now().getTime();
  }

  async #log(
    level: 'warn' | 'error',
    event: string,
    data: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    const { runLog, calls, model } = this.#options;
    await runLog.append({ level, event, taskKey: calls.taskKey, data: { model, ...data } });
  }
}
