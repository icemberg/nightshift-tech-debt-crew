import { z } from 'zod';

import { isPlainDecimal } from '../config/plain-number.ts';
import { PermanentError, TransientError, type InfrastructureError } from '../domain/errors.ts';
import { truncateUntrusted } from '../domain/policies/untrusted-text.ts';
import { MODEL_QUOTA_REACHED } from './model-calls.ts';

// What the answers of aicredits.in mean (https://aicredits.in/docs). Every text in them is from outside: it
// may go to the log, cut short, but never into an error, whose message can reach a report and a prompt.

/** An answer with its whole body read. */
export interface Answer {
  readonly status: number;
  readonly headers: Headers;
  readonly body: string;
}

export const RATE_LIMITED_STATUS = 429;

const MAX_LOGGED_CHARS = 300;
/** The length of the rate limit window, for an answer that does not say how long to wait. */
const RATE_LIMIT_WINDOW_MS = 60_000;
/** So that a wait of 0 seconds cannot turn into a busy loop. */
const MIN_WAIT_MS = 1_000;

const WHOLE_SECONDS = /^\d{1,9}$/;

const errorSchema = z.object({
  error: z.object({ type: z.string().optional(), message: z.string().optional() }),
});

/** True for an answer that holds a completion. */
export function isServed({ status }: Answer): boolean {
  return status >= 200 && status < 300;
}

/** A header, cut short for the log, or undefined when it is missing or empty. */
export function headerOf({ headers }: Answer, name: string): string | undefined {
  const value = headers.get(name)?.trim() ?? '';
  return value === '' ? undefined : forLog(value);
}

/** What a refusal says about itself, for the log only. */
export function refusalDetails({ status, body }: Answer): Readonly<Record<string, unknown>> {
  const { type, message = body } = parseError(body);
  return { status, type: type === undefined ? undefined : forLog(type), message: forLog(message) };
}

function parseError(body: string): z.output<typeof errorSchema>['error'] {
  try {
    return errorSchema.safeParse(JSON.parse(body)).data?.error ?? {};
  } catch {
    return {};
  }
}

function forLog(text: string): string {
  return truncateUntrusted(text, MAX_LOGGED_CHARS).text;
}

/** The error for a refusal other than a rate limit. `model` is the vendor:model id of the settings. */
export function refusalError(status: number, model: string): InfrastructureError {
  const options = { context: { status, model } };
  const http = `HTTP ${String(status)}`;
  const permanent = (code: string, what: string): PermanentError =>
    new PermanentError(code, `${what} (${http})`, options);
  switch (status) {
    case 401:
      return permanent('MODEL_KEY_REFUSED', 'aicredits refused AICREDITS_API_KEY');
    case 402:
      return permanent(
        MODEL_QUOTA_REACHED,
        'The aicredits wallet is empty, or the budget of its key is used up',
      );
    case 503:
      return permanent('MODEL_UNAVAILABLE', `aicredits has no provider for ${model}`);
    default:
      return status >= 500
        ? new TransientError(`MODEL_HTTP_${String(status)}`, `aicredits failed (${http})`, options)
        : permanent('MODEL_REQUEST_REFUSED', `aicredits refused a request for ${model}`);
  }
}

/** How long a rate limit asks to wait: the longer one when both headers say it. */
export function rateLimitWaitMs({ headers }: Answer): number {
  const waits = ['retry-after', 'x-ratelimit-reset']
    .map((name) => headers.get(name)?.trim() ?? '')
    .filter((value) => WHOLE_SECONDS.test(value))
    .map((value) => Number(value) * 1_000);
  return waits.length === 0 ? RATE_LIMIT_WINDOW_MS : Math.max(MIN_WAIT_MS, ...waits);
}

/** What the answer cost in rupees, when aicredits says it in a usable way. */
export function costInrOf({ headers }: Answer): number | undefined {
  const value = headers.get('x-aicredits-cost-inr')?.trim() ?? '';
  return isPlainDecimal(value) ? Number(value) : undefined;
}

/**
 * SWAPPED: aicredits sent the call to another model, or does not say to which. X-Redirected-From is its sign
 * of a redirect. DIFFERS: there was no redirect, but the model that answered has another name.
 */
export type ModelMatch = 'SAME' | 'DIFFERS' | 'SWAPPED';

export function matchOf({ headers }: Answer, model: string): ModelMatch {
  const used = headers.get('x-model-used')?.trim() ?? '';
  const requested = model.slice(model.indexOf(':') + 1);
  const isSame = used !== '' && plainName(used) === plainName(requested);
  if (headers.has('x-redirected-from')) {
    return isSame ? 'SAME' : 'SWAPPED';
  }
  return isSame || used === '' ? 'SAME' : 'DIFFERS';
}

/** The name without its optional provider, as in anthropic/claude-haiku-5.5. */
function plainName(name: string): string {
  return name.toLowerCase().replace(/^[^/]+\//, '');
}
