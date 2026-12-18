import type { GateStatus } from './gate-result.ts';

export interface MergeFacts {
  /** The gate for the exact commit to be merged. */
  readonly gate: GateStatus;
  readonly testsPassed: boolean;
  /** AUTO_MERGE: off by default, so a human merges. */
  readonly autoMerge: boolean;
}

/** A change may be merged only when the gate PASSED, the tests passed and AUTO_MERGE is on. */
export function mayMerge(facts: MergeFacts): boolean {
  return facts.gate === 'PASSED' && facts.testsPassed && facts.autoMerge;
}
