import type { RunEvent } from '../ports/run-log.ts';

/**
 * Logged once per paid call: `data: { id, usd, coveredUsd }`. `usd` is the full estimate at API prices and
 * `coveredUsd` the part a subscription pays. The id makes a replayed step count once.
 */
export const SPEND_EVENT = 'spend.recorded';

/**
 * Logged once per fixer run whose cost is not known, or only in part: `data: { id, usd, coveredUsd }` with what
 * it is charged instead (`unknownCharge`). Counts like SPEND_EVENT.
 */
export const SPEND_UNKNOWN_EVENT = 'spend.unknown';

/** Logged when the cost cap stopped a fixer run: `data: { maxRunUsd }`, the budget it was cut from. */
export const COST_CAP_REACHED_EVENT = 'spend.cap_reached';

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
  /** The runs of unknown cost, and what they are charged. The amounts above hold it already. */
  readonly unknown?: { readonly runs: number; readonly usd: number };
  /** The largest budget whose rest was too small for a run. */
  readonly cappedAtUsd?: number;
}

const SPEND_EVENTS: ReadonlySet<string> = new Set([SPEND_EVENT, SPEND_UNKNOWN_EVENT]);

/**
 * The night's spend: the sum over the spend events, each `id` counted once. An entry without a string id,
 * or whose `usd` is not a finite, non-negative number, is ignored. When the covered part is missing or
 * invalid, the whole amount is billable; it is never more than the amount itself.
 */
export function nightSpend(events: readonly RunEvent[]): NightSpend {
  const seen = new Set<string>();
  const total = { estimatedUsd: 0, coveredUsd: 0, billableUsd: 0 };
  const unknown = { runs: 0, usd: 0 };
  for (const { event, data } of events.filter((entry) => SPEND_EVENTS.has(entry.event))) {
    const { id, usd, coveredUsd } = data;
    if (typeof id === 'string' && isAmount(usd) && !seen.has(id)) {
      const covered = isAmount(coveredUsd) ? Math.min(coveredUsd, usd) : 0;
      seen.add(id);
      total.estimatedUsd += usd;
      total.coveredUsd += covered;
      // Added up by itself: a difference of two sums could leave a trace of a covered run.
      total.billableUsd += usd - covered;
      if (event === SPEND_UNKNOWN_EVENT) {
        unknown.runs += 1;
        unknown.usd += usd;
      }
    }
  }
  return Object.freeze({
    ...total,
    ...(unknown.runs === 0 ? {} : { unknown: Object.freeze(unknown) }),
    ...cappedAt(events),
  });
}

function cappedAt(events: readonly RunEvent[]): Pick<NightSpend, 'cappedAtUsd'> {
  const budgets = events
    .filter(({ event }) => event === COST_CAP_REACHED_EVENT)
    .map(({ data }) => data.maxRunUsd)
    .filter(isAmount);
  return budgets.length === 0 ? {} : { cappedAtUsd: Math.max(...budgets) };
}

/**
 * True once the night's budget (MAX_RUN_USD) is used up: no new work starts. That is also so when its rest was
 * too small for a run to go on, until a person raises it: every later run would stop in the same way.
 */
export function isBudgetReached(
  { billableUsd, cappedAtUsd = 0 }: NightSpend,
  maxRunUsd: number,
): boolean {
  return billableUsd >= maxRunUsd || cappedAtUsd >= maxRunUsd;
}

/** How many times the shift resumed after a crash, for the morning report. */
export function recoveredCrashes(events: readonly RunEvent[]): number {
  return events.filter((event) => event.event === SHIFT_RESUMED_EVENT).length;
}

export function isAmount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}
