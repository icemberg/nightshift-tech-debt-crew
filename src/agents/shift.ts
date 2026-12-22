import type { EscalateTask } from '../application/use-cases/escalate-task.ts';
import type { PublishReport } from '../application/use-cases/publish-report.ts';
import type { FixTaskState } from '../domain/model/fix-task.ts';
import { isBudgetReached, nightSpend, SHIFT_RESUMED_EVENT } from '../domain/policies/budget.ts';
import { CircuitBreaker, countsForBreaker } from '../domain/policies/circuit-breaker.ts';
import { nextStepOf } from '../domain/policies/next-step.ts';
import {
  crashesDuring,
  lastShift,
  MAX_RESUMES,
  SHIFT_CLEANED_UP_EVENT,
  SHIFT_ENDED_EVENT,
  SHIFT_NOT_RESUMED_EVENT,
  SHIFT_STARTED_EVENT,
  TASK_LEFT_EVENT,
  TASK_TAKEN_EVENT,
} from '../domain/policies/shift-history.ts';
import type { AgentCall } from './agent-runner.ts';
import { reporterInput } from './inputs.ts';
import type { IssueEnding, IssueRuns } from './issue-runs.ts';
import type { ModelStop } from './model-calls.ts';
import { ScoutRounds, type ScoutRoundsParts } from './scout-rounds.ts';
import { codeOf, nightEndingOf, stopsTheShift } from './shift-stop.ts';
import { mayPass, StepRecovery, type Step, type StepRecoveryParts } from './step-recovery.ts';

export interface ShiftParts extends ScoutRoundsParts, StepRecoveryParts {
  readonly reporter: AgentCall;
  readonly issueRuns: Pick<IssueRuns, 'work' | 'abandon'>;
  /** Why a model vendor takes no more calls tonight, once that has happened. */
  readonly modelStop: () => ModelStop | undefined;
  /** What code does when the Reporter does not do its work. */
  readonly publishReport: PublishReport;
  readonly escalateTask: EscalateTask;
}

export interface ShiftOptions {
  /** The id of the night: its report's id. */
  readonly night: string;
  readonly endsAt: Date;
  readonly scoutIntervalMinutes: number;
  readonly maxConsecutiveFailures: number;
  readonly maxRunUsd: number;
}

/** TOO_LATE: the shift began after its end, with nothing to resume, so it did nothing. */
export type ShiftEnding =
  'SHIFT_OVER' | 'BUDGET_REACHED' | 'CIRCUIT_OPEN' | 'TESTS_CANNOT_RUN' | 'TOO_LATE' | ModelStop;

const WHY: ReadonlyMap<ShiftEnding, string> = new Map<ShiftEnding, string>([
  ['SHIFT_OVER', 'SHIFT_END_TIME came'],
  ['BUDGET_REACHED', 'MAX_RUN_USD was reached'],
  ['CIRCUIT_OPEN', 'too many steps failed in a row for reasons outside the crew'],
  ['QUOTA_REACHED', 'the aicredits wallet is empty, or the budget of its key is used up'],
  ['RATE_LIMITED', 'a service asked to wait past SHIFT_END_TIME'],
  ['TESTS_CANNOT_RUN', 'Maven misses files that the offline sandbox needs; prefetch fetches them'],
]);

const LOGGED_AFTER_A_CRASH: ReadonlySet<string> = new Set([
  SHIFT_CLEANED_UP_EVENT,
  SHIFT_NOT_RESUMED_EVENT,
]);

/**
 * One night's work (ARCHITECTURE.md §8): scout when the queue is empty, take one issue at a time, and write
 * the report at the end. An outage is waited out (StepRecovery). Any other error ends its task, not the night;
 * only a stop signal or broken records do.
 */
export class Shift {
  readonly #parts: ShiftParts;
  readonly #options: ShiftOptions;
  readonly #breaker: CircuitBreaker;
  readonly #rounds: ScoutRounds;
  readonly #recovery: StepRecovery;
  /** Set by an error that every later task would meet too. */
  #nightEnding: ShiftEnding | undefined;
  /** The tasks this process has worked on: none is taken twice, whatever state it was left in. */
  readonly #handled = new Set<string>();

  public constructor(parts: ShiftParts, options: ShiftOptions) {
    this.#parts = parts;
    this.#options = options;
    this.#breaker = new CircuitBreaker(options.maxConsecutiveFailures);
    this.#recovery = new StepRecovery(parts, options.endsAt);
    this.#rounds = new ScoutRounds(parts, {
      intervalMinutes: options.scoutIntervalMinutes,
      onListed: () => {
        this.#breaker.recordSuccess();
      },
    });
  }

  public async run(): Promise<ShiftEnding> {
    if (!(await this.#begin())) {
      return 'TOO_LATE';
    }
    const ending = await this.#work();
    await this.#report(ending);
    await this.#log(SHIFT_ENDED_EVENT, { ending });
    return ending;
  }

  async #begin(): Promise<boolean> {
    const events = await this.#parts.runLog.readAll();
    const last = lastShift(events);
    if (last === 'CUT_SHORT') {
      const lastSign = events.findLast(({ event }) => !LOGGED_AFTER_A_CRASH.has(event));
      const gapMs = this.#now() - Date.parse(lastSign?.ts ?? '');
      await this.#log(SHIFT_RESUMED_EVENT, { gapMs }, 'warn');
      return true;
    }
    // One that a person stopped has not reported yet, and may have left work half done.
    if (this.#isOver() && last !== 'STOPPED') {
      return false;
    }
    await this.#log(SHIFT_STARTED_EVENT, { endsAt: this.#options.endsAt.toISOString() });
    return true;
  }

  /** Works until the night is over, the money is spent or the circuit breaker is open. */
  async #work(): Promise<ShiftEnding> {
    for (;;) {
      if (this.#breaker.isOpen) {
        return 'CIRCUIT_OPEN';
      }
      const task = await this.#nextTask();
      const isNewWork = task === undefined || task.status === 'QUEUED';
      const stop = this.#nightEnding ?? this.#parts.modelStop();
      if (isNewWork && stop !== undefined) {
        return stop;
      }
      if (isNewWork && this.#isOver()) {
        return 'SHIFT_OVER';
      }
      if (isNewWork && (await this.#isBudgetReached())) {
        return 'BUDGET_REACHED';
      }
      if (task !== undefined) {
        await this.#workOn(task.issue.key);
      } else {
        await this.#scoutWhenDue();
      }
    }
  }

  /** Work in progress first, as after a crash; then the queue, in the Scout's order. */
  async #nextTask(): Promise<FixTaskState | undefined> {
    const open = (await this.#parts.ledger.all()).filter(
      ({ issue, status }) => nextStepOf(status) !== undefined && !this.#handled.has(issue.key),
    );
    return open.find(({ status }) => status !== 'QUEUED') ?? open[0];
  }

  async #workOn(key: string): Promise<void> {
    this.#handled.add(key);
    const crashes = crashesDuring(await this.#parts.runLog.readAll(), key);
    await this.#log(TASK_TAKEN_EVENT, { crashes }, 'info', key);
    await this.#isolated(
      key,
      crashes > MAX_RESUMES
        ? () => this.#giveUp(key, crashes)
        : async (): Promise<IssueEnding> => {
            const ending = await this.#parts.issueRuns.work(key, () => !this.#isOver());
            this.#breaker.recordSuccess();
            return ending;
          },
    );
    await this.#log(TASK_LEFT_EVENT, {}, 'info', key);
  }

  /** A task that crashes keep cutting short may be what brings the crew down, so a human gets it. */
  async #giveUp(key: string, crashes: number): Promise<void> {
    await this.#parts.issueRuns.abandon(key);
    const reason = `The crew broke off ${String(crashes)} times while it worked on this issue, so it does not try it again`;
    await this.#parts.escalateTask.execute({ key, reason, cause: 'crew' });
  }

  async #scoutWhenDue(): Promise<void> {
    const wait = await this.#rounds.waitMs();
    if (wait > 0) {
      await this.#parts.clock.wait(Math.min(wait, this.#options.endsAt.getTime() - this.#now()));
      return;
    }
    await this.#isolated(undefined, (isAgain) => this.#rounds.run(isAgain));
  }

  /** The Reporter writes the report. When it publishes none, code does, with the same numbers. */
  async #report(reason: ShiftEnding): Promise<void> {
    const { reporter, publishReport } = this.#parts;
    const why = WHY.get(reason) ?? reason;
    const before = await this.#reportCount();
    const ending = await reporter(reporterInput(why));
    if ((await this.#reportCount()) > before) {
      return;
    }
    const error = ending.kind === 'failed' ? ending.error : undefined;
    await this.#log('report.fallback', { ending: ending.kind, error }, 'warn');
    const narrative = `The shift ended because ${why}. The Reporter wrote no text for this night, so only the numbers above and the list of issues that need a human are reported.`;
    await publishReport.execute({ shiftDate: this.#options.night, narrative });
  }

  async #reportCount(): Promise<number> {
    const events = await this.#parts.runLog.readAll();
    return events.filter(({ event }) => /^report\.(?:published|already_sent)$/.test(event)).length;
  }

  /** Keeps a failure inside its step: the task goes to a human, and the night goes on. */
  async #isolated(key: string | undefined, step: Step): Promise<void> {
    const result = await this.#recovery.run(step, key);
    if (result.kind === 'DONE') {
      return;
    }
    const { error } = result;
    if (stopsTheShift(error)) {
      throw error;
    }
    const nightEnding = nightEndingOf(error);
    this.#nightEnding ??= nightEnding;
    if (nightEnding !== undefined || result.kind === 'OUTLASTED') {
      await this.#park(key, error);
    } else {
      await this.#failed(key, error);
    }
  }

  /** Leaves the task as it is: nothing is wrong with it, and what it has reached is in the ledger. */
  async #park(key: string | undefined, error: unknown): Promise<void> {
    const code = codeOf(error);
    if (key === undefined) {
      await this.#log('scout.failed', { code, error }, 'warn');
      return;
    }
    const status = (await this.#parts.ledger.get(key))?.status;
    await this.#log('task.parked', { status, code }, 'warn', key);
  }

  async #failed(key: string | undefined, error: unknown): Promise<void> {
    const code = codeOf(error);
    const event = key === undefined ? 'scout.failed' : 'task.failed';
    await this.#log(event, { code, error }, 'error', key);
    if (key !== undefined) {
      const reason = `The crew failed (${code}): ${error instanceof Error ? error.message : String(error)}`;
      const cause = mayPass(error) ? 'outage' : 'crew';
      await this.#parts.escalateTask.execute({ key, reason, cause });
    }
    await this.#countFailure(error);
  }

  async #countFailure(error: unknown): Promise<void> {
    if (!countsForBreaker(error)) {
      return;
    }
    this.#breaker.recordFailure();
    if (this.#breaker.isOpen) {
      await this.#log('shift.circuit_opened', {}, 'error');
    }
  }

  async #isBudgetReached(): Promise<boolean> {
    const spend = nightSpend(await this.#parts.runLog.readAll());
    return isBudgetReached(spend, this.#options.maxRunUsd);
  }

  #isOver(): boolean {
    return this.#now() >= this.#options.endsAt.getTime();
  }

  #now(): number {
    return this.#parts.clock.now().getTime();
  }

  async #log(
    event: string,
    data: Readonly<Record<string, unknown>>,
    level: 'info' | 'warn' | 'error' = 'info',
    taskKey?: string,
  ): Promise<void> {
    await this.#parts.runLog.append({ level, event, taskKey, data });
  }
}
