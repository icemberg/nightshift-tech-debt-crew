import type { InfrastructureError } from '../domain/errors.ts';
import { RATE_LIMIT_OUTLASTS_SHIFT } from '../domain/policies/rate-limit.ts';

/** The vendor wants money before it answers again. */
export const MODEL_QUOTA_REACHED = 'MODEL_QUOTA_REACHED';

/** Why the vendor takes no more calls tonight. The shift then takes no new work. */
export type ModelStop = 'QUOTA_REACHED' | 'RATE_LIMITED';

const STOPS: ReadonlyMap<string, ModelStop> = new Map<string, ModelStop>([
  [MODEL_QUOTA_REACHED, 'QUOTA_REACHED'],
  // The vendor wants a wait that the shift cannot give.
  [RATE_LIMIT_OUTLASTS_SHIFT, 'RATE_LIMITED'],
]);

export function stopOf(error: InfrastructureError): ModelStop | undefined {
  return STOPS.get(error.code);
}

/** What became of one model call, as far as Omega cannot tell. */
export interface CallReport {
  readonly error: InfrastructureError | undefined;
  /** What the vendor says the answer cost, in rupees. */
  readonly costInr: number | undefined;
  /** True when the vendor gave an answer, and so may charge for it. */
  readonly served: boolean;
  /** Tries that got no answer, but may have been charged. */
  readonly unansweredTries: number;
}

/**
 * Carries what the fetch of a vendor knows past Omega, whose errors hold only text, to the code that counts
 * the spend and ends the run. The crew makes one model call at a time, so one slot is enough.
 */
export class ModelCalls {
  #taskKey: string | undefined;
  #last: CallReport | undefined;
  #stop: ModelStop | undefined;

  /** The task the calls from now on are for. */
  public begin(taskKey: string | undefined): void {
    this.#taskKey = taskKey;
    this.#last = undefined;
  }

  public get taskKey(): string | undefined {
    return this.#taskKey;
  }

  /** Why a vendor has stopped the crew, once one has. */
  public get stop(): ModelStop | undefined {
    return this.#stop;
  }

  public report(report: CallReport): void {
    this.#last = report;
    this.#stop ??= report.error === undefined ? undefined : stopOf(report.error);
  }

  /** The report of the last call, once. Undefined for a vendor that makes none. */
  public take(): CallReport | undefined {
    const last = this.#last;
    this.#last = undefined;
    return last;
  }
}
