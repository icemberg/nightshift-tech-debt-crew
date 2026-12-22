import type { RunEvent } from '../ports/run-log.ts';
import { isAmount, SPEND_EVENT, SPEND_UNKNOWN_EVENT } from './budget.ts';

// What a run of the fixer costs when it does not say so itself, and how much it may cost at all.

/** The `source` of a spend event of the fixer. The model calls of the agents name their model instead. */
export const FIXER_SPEND_SOURCE = 'tirion';

export interface Charge {
  readonly usd: number;
  readonly coveredUsd: number;
}

const MICROS_PER_USD = 1_000_000;

/**
 * True when a subscription covered the whole of tonight's last fixer run: evidence for the next. A run that did
 * not say what it cost is no evidence, however it was charged itself: the quota may have run out during it.
 */
export function isFixerCovered(events: readonly RunEvent[]): boolean {
  const last = events.findLast(
    ({ event, data }) =>
      event === SPEND_UNKNOWN_EVENT ||
      (event === SPEND_EVENT &&
        data.source === FIXER_SPEND_SOURCE &&
        isAmount(data.usd) &&
        data.usd > 0),
  );
  const { usd, coveredUsd } = last?.data ?? {};
  return last?.event === SPEND_EVENT && isAmount(usd) && isAmount(coveredUsd) && coveredUsd >= usd;
}

/**
 * What to charge for the part of a run whose cost is not known: the most the run can have cost, less what is
 * known of it. It counts as covered only when the run before was, and the known part does not say otherwise.
 */
export function unknownCharge(
  worstCaseUsd: number,
  known: Charge | undefined,
  wasCovered: boolean,
): Charge {
  const usd = Math.max(0, worstCaseUsd - (known?.usd ?? 0));
  const isCovered = wasCovered && (known === undefined || known.coveredUsd >= known.usd);
  return Object.freeze({ usd, coveredUsd: isCovered ? usd : 0 });
}

/**
 * The cost cap of a run as text with 6 decimals, which is as fine as Tirion takes it: what is left of the
 * budget, rounded down. Tirion refuses 0, so with nothing left it is the smallest amount there is.
 */
export function remainingCapUsd(maxRunUsd: number, billedUsd: number): string {
  const micros = Math.max(1, Math.floor((maxRunUsd - billedUsd) * MICROS_PER_USD));
  return (micros / MICROS_PER_USD).toFixed(6);
}
