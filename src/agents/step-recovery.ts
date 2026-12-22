import { NightShiftError, TransientError } from '../domain/errors.ts';
import { backoffMs, MAX_RETURNS } from '../domain/policies/backoff.ts';
import {
  SHIFT_CONTINUED_EVENT,
  SHIFT_WAITING_ENDED_EVENT,
  SHIFT_WAITING_EVENT,
} from '../domain/policies/waiting-time.ts';
import type { Clock } from '../domain/ports/clock.ts';
import type { RunLog } from '../domain/ports/run-log.ts';
import type { ServiceHealth } from '../domain/ports/service-health.ts';
import { codeOf } from './shift-stop.ts';

export interface StepRecoveryParts {
  readonly clock: Clock;
  readonly runLog: RunLog;
  readonly health: ServiceHealth;
  /** Returns a number in [0, 1), like Math.random. */
  readonly random: () => number;
}

/** How a step ended. OUTLASTED: something it needs was still down at SHIFT_END_TIME. */
export type StepEnding =
  { readonly kind: 'DONE' } | { readonly kind: 'OUTLASTED' | 'FAILED'; readonly error: unknown };

/** A step of the shift. Every one picks up from the records, so it can run again after any failure. */
export type Step = (isAgain: boolean) => Promise<unknown>;

/** The waits before the first looks at a service that is down. */
const FIRST_LOOKS_MS = [5_000, 10_000, 20_000, 40_000];
const LOOK_EVERY_MS = 60_000;

// Not transient by themselves, but an outage causes them too.
const OUTAGE_CODES: ReadonlySet<string> = new Set(['DOCKER_NOT_RUNNING', 'MODEL_FAILED']);
/** The provider's client has tried this one several times already. */
const NEVER_RETURNED = 'MODEL_FAILED';

/**
 * The one place that repeats a step (ARCHITECTURE.md §20). When a service is down it waits, however long, and
 * runs the step again: an outage costs waiting time and nothing else. While every service answers, a failure
 * that may pass gets MAX_RETURNS more tries.
 */
export class StepRecovery {
  readonly #parts: StepRecoveryParts;
  readonly #endsAt: Date;

  public constructor(parts: StepRecoveryParts, endsAt: Date) {
    this.#parts = parts;
    this.#endsAt = endsAt;
  }

  public async run(step: Step, taskKey?: string): Promise<StepEnding> {
    let returns = 0;
    // Kept over all outages of a step, so that a service which comes and goes is asked less and less often.
    let looks = 0;
    for (let tries = 1; ; tries += 1) {
      const error = await failureOf(() => step(tries > 1));
      if (error === undefined) {
        return { kind: 'DONE' };
      }
      const outage = mayPass(error.value)
        ? await this.#waitOut(error.value, looks, taskKey)
        : 'NONE';
      if (outage === 'OUTLASTED') {
        return { kind: 'OUTLASTED', error: error.value };
      }
      if (typeof outage === 'number') {
        looks = outage;
      } else if (mayReturn(error.value) && returns < MAX_RETURNS) {
        returns += 1;
        await this.#backOff(error.value, returns, taskKey);
      } else {
        return { kind: 'FAILED', error: error.value };
      }
    }
  }

  /** NONE when every service answers; else the number of looks it took until they did. */
  async #waitOut(
    error: unknown,
    looksBefore: number,
    taskKey: string | undefined,
  ): Promise<'NONE' | 'OUTLASTED' | number> {
    const { clock, health } = this.#parts;
    const services = await health.down();
    if (services.length === 0) {
      return 'NONE';
    }
    const since = clock.now().getTime();
    await this.#log(SHIFT_WAITING_EVENT, { down: services, code: codeOf(error) }, taskKey);
    for (let looks = looksBefore; ; looks += 1) {
      const leftMs = this.#endsAt.getTime() - clock.now().getTime();
      const downMs = clock.now().getTime() - since;
      if (leftMs <= 0) {
        await this.#log(SHIFT_WAITING_ENDED_EVENT, { downMs, services }, taskKey);
        return 'OUTLASTED';
      }
      await clock.wait(Math.min(FIRST_LOOKS_MS.at(looks) ?? LOOK_EVERY_MS, leftMs));
      if ((await health.down()).length === 0) {
        const wholeMs = clock.now().getTime() - since;
        await this.#log(SHIFT_CONTINUED_EVENT, { downMs: wholeMs, services }, taskKey);
        return looks + 1;
      }
    }
  }

  async #backOff(error: unknown, returns: number, taskKey: string | undefined): Promise<void> {
    const delayMs = backoffMs(returns, this.#parts.random);
    const data = { code: codeOf(error), nextTry: returns + 1, delayMs };
    await this.#log('retry.scheduled', data, taskKey);
    await this.#parts.clock.wait(delayMs);
  }

  async #log(
    event: string,
    data: Readonly<Record<string, unknown>>,
    taskKey: string | undefined,
  ): Promise<void> {
    await this.#parts.runLog.append({ level: 'warn', event, taskKey, data });
  }
}

/** The error in an object of its own, since anything can be thrown, `undefined` included. */
async function failureOf(
  work: () => Promise<unknown>,
): Promise<{ readonly value: unknown } | undefined> {
  try {
    await work();
    return undefined;
  } catch (error) {
    return { value: error };
  }
}

/** True for a failure that something outside the crew causes, so that it may pass by itself. */
export function mayPass(error: unknown): boolean {
  return (
    error instanceof TransientError ||
    (error instanceof NightShiftError && OUTAGE_CODES.has(error.code))
  );
}

function mayReturn(error: unknown): boolean {
  return mayPass(error) && codeOf(error) !== NEVER_RETURNED;
}
