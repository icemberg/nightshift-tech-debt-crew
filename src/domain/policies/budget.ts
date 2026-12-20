import type { RunEvent } from '../ports/run-log.ts';

/**
 * Logged once per paid call: `data: { id, usd, coveredUsd }`. `usd` is the full estimate at API prices and
 * `coveredUsd` the part a subscription pays. The id makes a replayed step count once.
 */
export const SPEND_EVENT = 'spend.recorded';

/** Logged when the shift restarts after a crash or a kill (ARCHITECTURE.md §9). */
export const SHIFT_RESUMED_EVENT = 'shift.resumed';

/** What a night cost, in US dollars. */
export interface NightSpend {
  /** Everything at API prices. */
  readonly estimatedUsd: number;
  /** The part of it that a subscription pays. */
  readonly coveredUsd: number;
  /** The rest, which is what MAX_RUN_USD caps. */
  readonly billableUsd: number;
}

/**
 * The night's spend: the sum over the spend events, each `id` counted once. An entry without a string id,
 * or whose `usd` is not a finite, non-negative number, is ignored. When the covered part is missing or
 * invalid, the whole amount is billable; it is never more than the amount itself.
 */
export function nightSpend(events: readonly RunEvent[]): NightSpend {
  const seen = new Set<string>();
  const total = { estimatedUsd: 0, coveredUsd: 0, billableUsd: 0 };
  for (const event of events.filter((entry) => entry.event === SPEND_EVENT)) {
    const { id, usd, coveredUsd } = event.data;
    if (typeof id === 'string' && isAmount(usd) && !seen.has(id)) {
      const covered = isAmount(coveredUsd) ? Math.min(coveredUsd, usd) : 0;
      seen.add(id);
      total.estimatedUsd += usd;
      total.coveredUsd += covered;
      // Added up by itself: a difference of two sums could leave a trace of a covered run.
      total.billableUsd += usd - covered;
    }
  }
  return Object.freeze(total);
}

/** True once the billable spend has reached the night's budget (MAX_RUN_USD): no new work starts. */
export function isBudgetReached(spend: NightSpend, maxRunUsd: number): boolean {
  return spend.billableUsd >= maxRunUsd;
}

/** How many times the shift resumed after a crash, for the morning report. */
export function recoveredCrashes(events: readonly RunEvent[]): number {
  return events.filter((event) => event.event === SHIFT_RESUMED_EVENT).length;
}

function isAmount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}
