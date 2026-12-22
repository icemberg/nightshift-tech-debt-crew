import type { FixTaskState } from '../model/fix-task.ts';

/** How the issues of a rule went tonight, for the Scout. */
export interface RuleRecord {
  readonly rule: string;
  readonly ready: number;
  readonly failedAttempts: number;
  readonly needsHuman: number;
}

/** A rule the crew takes no more issues of tonight. */
export interface LeftOutRule {
  readonly rule: string;
  /** The issues whose fixes failed in a row. */
  readonly keys: readonly string[];
}

/** After this many failed fixes in a row, more of the same rule would most likely cost money for nothing. */
const MAX_FAILED_IN_A_ROW = 2;

const FAILED: ReadonlySet<string> = new Set(['FAILED', 'REJECTED']);

/** One record for each rule with something to tell. A failure of the crew or outside it is no hand-over here. */
export function ruleRecords(tasks: readonly FixTaskState[]): readonly RuleRecord[] {
  const rules = [...new Set(tasks.map(({ issue }) => issue.rule))];
  return rules
    .map((rule): RuleRecord => {
      const own = tasks.filter(({ issue }) => issue.rule === rule);
      const attempts = own.flatMap((task) => task.attempts);
      return {
        rule,
        ready: own.filter((task) => verdictOf(task) === 'HELD').length,
        failedAttempts: attempts.filter(({ outcome }) => FAILED.has(outcome)).length,
        needsHuman: own.filter(isHandedOverForFix).length,
      };
    })
    .filter(({ ready, failedAttempts, needsHuman }) => ready + failedAttempts + needsHuman > 0);
}

/**
 * The rules whose fixes failed twice in a row tonight, in the order in which the issues ended. A rule that is
 * out stays out for the night. Read from the ledger each time, so it holds over a restart.
 */
export function leftOutRules(tasks: readonly FixTaskState[]): readonly LeftOutRule[] {
  const failedInARow = new Map<string, readonly string[]>();
  const leftOut = new Map<string, LeftOutRule>();
  for (const task of tasks.toSorted((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt))) {
    const { rule, key } = task.issue;
    const verdict = verdictOf(task);
    if (verdict === 'NONE' || leftOut.has(rule)) {
      continue;
    }
    const keys = verdict === 'HELD' ? [] : [...(failedInARow.get(rule) ?? []), key];
    failedInARow.set(rule, keys);
    if (keys.length >= MAX_FAILED_IN_A_ROW) {
      leftOut.set(rule, Object.freeze({ rule, keys: Object.freeze(keys) }));
    }
  }
  return [...leftOut.values()];
}

/** What a task says about fixes of its rule. NONE: it is not done, or ended for no fault of a fix. */
function verdictOf(task: FixTaskState): 'HELD' | 'FAILED' | 'NONE' {
  const { status, attempts } = task;
  if (status === 'READY' || status === 'MERGED') {
    return 'HELD';
  }
  const isTooBig = status === 'SKIPPED' && attempts.length > 0;
  return isTooBig || isHandedOverForFix(task) ? 'FAILED' : 'NONE';
}

function isHandedOverForFix({ status, handOverCause }: FixTaskState): boolean {
  return status === 'NEEDS_HUMAN' && handOverCause === 'fix';
}
