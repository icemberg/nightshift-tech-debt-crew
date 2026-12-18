import type { RunEvent } from '../ports/run-log.ts';

/** Logged once per paid call: `data: { id, usd }`. The id makes a replayed step count once. */
export const SPEND_EVENT = 'spend.recorded';

/** Logged when the shift restarts after a crash or a kill (ARCHITECTURE.md §9). */
export const SHIFT_RESUMED_EVENT = 'shift.resumed';

/**
 * The night's spend in USD: the sum of every spend event's `usd`, each `id` counted once. An entry
 * without a string id or with an amount that is not a finite, non-negative number is ignored.
 */
export function spentUsd(events: readonly RunEvent[]): number {
  const byId = new Map<string, number>();
  for (const event of events.filter((entry) => entry.event === SPEND_EVENT)) {
    const { id, usd } = event.data;
    if (typeof id === 'string' && isAmount(usd) && !byId.has(id)) {
      byId.set(id, usd);
    }
  }
  return [...byId.values()].reduce((sum, usd) => sum + usd, 0);
}

/** True once the spend has reached the night's budget (MAX_RUN_USD): no new work starts. */
export function isBudgetReached(spent: number, maxRunUsd: number): boolean {
  return spent >= maxRunUsd;
}

/** How many times the shift resumed after a crash, for the morning report. */
export function recoveredCrashes(events: readonly RunEvent[]): number {
  return events.filter((event) => event.event === SHIFT_RESUMED_EVENT).length;
}

function isAmount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}
