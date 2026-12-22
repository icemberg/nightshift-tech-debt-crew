import { z } from 'zod';

import { PermanentError, TransientError } from '../../domain/errors.ts';
import type { FixOutcome } from '../../domain/ports/code-fixer.ts';
import type { JsonParse } from '../json/parse-json.ts';
import { outputExcerpt } from '../process/output-excerpt.ts';
import type { ProcessResult } from '../process/process-runner.ts';

const costSchema = z.object({
  /** The whole cost at API prices. */
  estimated_usd_micros: z.number().nonnegative().nullish(),
  /** The part a subscription pays. When it cannot be read, nothing counts as covered. */
  subscription_covered_usd_micros: z.number().nonnegative().catch(0).default(0),
});

/** The fields we use of the object `tirion --format result-json` prints; it has many more. */
export const tirionResultSchema = z.object({
  schema_version: z.literal(1),
  /** Missing when Tirion stopped before it opened a session. */
  session_id: z.string().min(1).nullish(),
  outcome: z.object({ status: z.string(), reason: z.string().nullish() }),
  exit_classification: z.string(),
  model_steps: z.int().nonnegative(),
  /** The provider's own ending, e.g. `end_turn` or `refusal`. */
  stop_reason: z.string().nullish(),
  final_text: z.string().nullish(),
  error: z.string().nullish(),
  /** How many requests were refused. The tools that asked are not named here. */
  permissions: z.object({ denied: z.int().nonnegative().default(0) }).nullish(),
  usage: z.object({
    /** The whole run. Missing when Tirion could not settle every charge in time. */
    session: costSchema.nullish(),
    /** The last turn only. */
    turn: costSchema.nullish(),
  }),
});

export type TirionResult = z.infer<typeof tirionResultSchema>;

export interface TirionCost {
  readonly usd: number;
  /** Never more than `usd`. */
  readonly coveredUsd: number;
  /** True when it is the last turn's cost, because the cost of the whole run is not known. */
  readonly isPartial: boolean;
}

const MICROS_PER_USD = 1_000_000;

/** The best known cost of a run. Both amounts come from the same part of the result. */
export function costOf({ usage }: TirionResult): TirionCost | undefined {
  for (const part of [usage.session, usage.turn]) {
    const micros = part?.estimated_usd_micros;
    if (typeof micros === 'number') {
      const covered = Math.min(part?.subscription_covered_usd_micros ?? 0, micros);
      return {
        usd: micros / MICROS_PER_USD,
        coveredUsd: covered / MICROS_PER_USD,
        isPartial: part !== usage.session,
      };
    }
  }
  return undefined;
}

const RETRY_EXIT_CODE = 75;
/** Bad arguments and a missing resource: the same call would fail the same way. */
const USAGE_EXIT_CODES: ReadonlySet<number | null> = new Set([2, 3]);
/** Interrupted and terminated; `--timeout` ends a run with 143. */
const STOPPED_EXIT_CODES: ReadonlySet<number | null> = new Set([130, 143]);

/** A limit stopped the run: its cost cap, or the most tokens of one request, which the error then names. */
const LIMIT_REACHED = 'budget_cap';
const TOKEN_LIMIT = 'max_conversation_tokens_per_request';

/** True when the cost cap stopped the run. */
export function stoppedByCostCap({ exit_classification, error }: TirionResult): boolean {
  return exit_classification === LIMIT_REACHED && error?.includes(TOKEN_LIMIT) !== true;
}

/** True when the run got far enough to have called a model. */
export function hasStarted(result: TirionResult): boolean {
  return isPresent(result.session_id) || result.model_steps > 0;
}

/** True when the run may have cost something, judged from what is known about it. */
export function mayHaveSpent(run: ProcessResult, parse: JsonParse<TirionResult>): boolean {
  return parse.ok ? hasStarted(parse.value) : !USAGE_EXIT_CODES.has(run.exitCode);
}

/** A run that asked for a permission nobody was there to give. Its session says which tool asked. */
export interface PermissionRefused {
  readonly status: 'PERMISSION_REFUSED';
  readonly sessionId: string | null | undefined;
}

/**
 * What a finished run means for the fix.
 *
 * @throws TransientError TIRION_RETRY when Tirion says that a retry is safe.
 * @throws PermanentError TIRION_NOT_STARTED when it never began, or INVALID_RESPONSE when its result
 *   cannot be read.
 */
export function outcomeOf(
  run: ProcessResult,
  parse: JsonParse<TirionResult>,
): FixOutcome | PermissionRefused {
  const result = parse.ok ? parse.value : undefined;
  if (run.status === 'TIMED_OUT' || STOPPED_EXIT_CODES.has(run.exitCode)) {
    return outcome('TIMED_OUT', `Tirion was stopped before it finished. ${answerOf(result)}`);
  }
  if (run.exitCode === RETRY_EXIT_CODE || result?.exit_classification === 'connection_lost') {
    throw new TransientError('TIRION_RETRY', `Tirion asks for a retry: ${detailOf(run, result)}`);
  }
  if (USAGE_EXIT_CODES.has(run.exitCode)) {
    throw notStarted(run, result);
  }
  if (!parse.ok) {
    const exit = String(run.exitCode);
    const message = `Cannot read the result of Tirion (exit ${exit}): ${parse.problem}`;
    throw new PermanentError('INVALID_RESPONSE', message);
  }
  return outcomeOfResult(run, parse.value);
}

function outcomeOfResult(run: ProcessResult, result: TirionResult): FixOutcome | PermissionRefused {
  const answer = answerOf(result);
  if (result.stop_reason === 'refusal') {
    return outcome('REFUSED', answer === '' ? 'The model declined the task.' : answer);
  }
  // Before the exit code: a run can go on after a refused request and still exit 0.
  if (askedForPermission(result)) {
    return { status: 'PERMISSION_REFUSED', sessionId: result.session_id };
  }
  if (run.exitCode === 0) {
    return answer === ''
      ? outcome('REFUSED', 'The model gave no answer.')
      : outcome('COMPLETED', answer);
  }
  if (!hasStarted(result) && result.exit_classification !== LIMIT_REACHED) {
    throw notStarted(run, result);
  }
  const reason = [result.exit_classification, result.outcome.reason].filter(isPresent).join(', ');
  const text = [result.error, answer].filter(isPresent).join(' ');
  return outcome('FAILED', `${reason}: ${text}`);
}

function askedForPermission(result: TirionResult): boolean {
  return (
    result.exit_classification === 'permission_fail' ||
    result.outcome.reason === 'fail_on_ask' ||
    (result.permissions?.denied ?? 0) > 0
  );
}

function notStarted(run: ProcessResult, result: TirionResult | undefined): PermanentError {
  const exit = String(run.exitCode);
  const message = `Tirion did not start (exit ${exit}): ${detailOf(run, result)}`;
  return new PermanentError('TIRION_NOT_STARTED', message);
}

function detailOf(run: ProcessResult, result: TirionResult | undefined): string {
  return outputExcerpt(isPresent(result?.error) ? result.error : run.stderr);
}

function answerOf(result: TirionResult | undefined): string {
  return result?.final_text?.trim() ?? '';
}

function isPresent(text: string | null | undefined): text is string {
  return text !== undefined && text !== null && text !== '';
}

function outcome(status: FixOutcome['status'], summary: string): FixOutcome {
  return Object.freeze({ status, summary: summary.trim() });
}
