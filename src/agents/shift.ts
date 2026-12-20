import type { EscalateTask } from '../application/use-cases/escalate-task.ts';
import type { PublishReport } from '../application/use-cases/publish-report.ts';
import type { ScoutIssues } from '../application/use-cases/scout-issues.ts';
import { DomainError, NightShiftError } from '../domain/errors.ts';
import type { FixTaskState } from '../domain/model/fix-task.ts';
import { isBudgetReached, nightSpend, SHIFT_RESUMED_EVENT } from '../domain/policies/budget.ts';
import { CircuitBreaker } from '../domain/policies/circuit-breaker.ts';
import { nextStepOf } from '../domain/policies/next-step.ts';
import {
  SHIFT_ENDED_EVENT,
  SHIFT_STARTED_EVENT,
  wasCutShort,
} from '../domain/policies/shift-history.ts';
import type { Clock } from '../domain/ports/clock.ts';
import type { RunLog } from '../domain/ports/run-log.ts';
import type { TaskLedger } from '../domain/ports/task-ledger.ts';
import type { AgentEnding } from './agent-runner.ts';
import type { CandidateBoard } from './candidate-board.ts';
import { reporterInput, SCOUT_INPUT } from './inputs.ts';
import type { IssueEnding, IssueRuns } from './issue-runs.ts';
import type { ModelStop } from './model-calls.ts';

/** Runs an agent once, with this input. Its tools have done their work when it ends. */
export type AgentCall = (input: string) => Promise<AgentEnding<unknown>>;

export interface ShiftParts {
  readonly clock: Clock;
  readonly ledger: TaskLedger;
  readonly runLog: RunLog;
  readonly board: CandidateBoard;
  readonly scout: AgentCall;
  readonly reporter: AgentCall;
  readonly issueRuns: Pick<IssueRuns, 'work'>;
  /** Why a model vendor takes no more calls tonight, once that has happened. */
  readonly modelStop: () => ModelStop | undefined;
  /** What code does when the Scout, or the Reporter, does not do its work. */
  readonly scoutIssues: ScoutIssues;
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
export type ShiftEnding = 'SHIFT_OVER' | 'BUDGET_REACHED' | 'CIRCUIT_OPEN' | 'TOO_LATE' | ModelStop;

const WHY: ReadonlyMap<ShiftEnding, string> = new Map<ShiftEnding, string>([
  ['SHIFT_OVER', 'SHIFT_END_TIME came'],
  ['BUDGET_REACHED', 'MAX_RUN_USD was reached'],
  ['CIRCUIT_OPEN', 'too many steps failed in a row for reasons outside the crew'],
  ['QUOTA_REACHED', 'the aicredits wallet is empty, or the budget of its key is used up'],
  ['RATE_LIMITED', 'aicredits asked to wait past SHIFT_END_TIME'],
]);

// The crew is being stopped, its model key is refused, or it can no longer trust or write its own records.
// Going on could repeat finished work, lose count of the spend, or send every task to a human for nothing.
const STOPS_THE_SHIFT = /^(?:INTERRUPTED$|MODEL_KEY_REFUSED$|LEDGER_|RUN_LOG_)/;

/**
 * One night's work (ARCHITECTURE.md §8): scout when the queue is empty, take one issue at a time, and write
 * the report at the end. An error ends its task, not the night; only a stop signal or broken records do.
 */
export class Shift {
  readonly #parts: ShiftParts;
  readonly #options: ShiftOptions;
  readonly #breaker: CircuitBreaker;
  /** The tasks this process has worked on: none is taken twice, whatever state it was left in. */
  readonly #handled = new Set<string>();
  #nextScoutAt = 0;

  public constructor(parts: ShiftParts, options: ShiftOptions) {
    this.#parts = parts;
    this.#options = options;
    this.#breaker = new CircuitBreaker(options.maxConsecutiveFailures);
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
    if (wasCutShort(events)) {
      const silentSince = Date.parse(events.at(-1)?.ts ?? '');
      const gapMs = this.#now() - silentSince;
      await this.#log(SHIFT_RESUMED_EVENT, { gapMs }, 'warn');
      return true;
    }
    if (this.#isOver()) {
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
      const modelStop = this.#parts.modelStop();
      if (isNewWork && modelStop !== undefined) {
        return modelStop;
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
    await this.#isolated(key, async (): Promise<IssueEnding> => {
      const ending = await this.#parts.issueRuns.work(key, () => !this.#isOver());
      this.#breaker.recordSuccess();
      return ending;
    });
  }

  async #scoutWhenDue(): Promise<void> {
    const wait = this.#nextScoutAt - this.#now();
    if (wait > 0) {
      await this.#parts.clock.wait(Math.min(wait, this.#options.endsAt.getTime() - this.#now()));
      return;
    }
    this.#nextScoutAt = this.#now() + this.#options.scoutIntervalMinutes * 60_000;
    await this.#isolated(undefined, () => this.#scout());
  }

  /** The Scout chooses among the candidates. When it queues none of them, code queues them all. */
  async #scout(): Promise<void> {
    const { board, scout, ledger, scoutIssues } = this.#parts;
    const { candidates, ...counts } = await board.refresh();
    this.#breaker.recordSuccess();
    if (candidates.length === 0) {
      await this.#log('scout.selected', { queued: [], ...counts });
      return;
    }
    const before = (await ledger.all()).length;
    const ending = await scout(SCOUT_INPUT);
    if (ending.kind === 'failed' && (ending.source === 'tool' || stopsTheShift(ending.error))) {
      throw ending.error;
    }
    const queued = (await ledger.all()).slice(before).map(({ issue }) => issue.key);
    if (queued.length > 0) {
      await this.#log('scout.selected', { queued, ...counts });
      return;
    }
    if (ending.kind === 'blocked') {
      return;
    }
    const error = ending.kind === 'failed' ? ending.error : undefined;
    await this.#log('scout.fallback', { ending: ending.kind, error }, 'warn');
    await scoutIssues.execute();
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
  async #isolated(key: string | undefined, step: () => Promise<unknown>): Promise<void> {
    try {
      await step();
    } catch (error) {
      if (stopsTheShift(error)) {
        throw error;
      }
      const code = codeOf(error);
      const event = key === undefined ? 'scout.failed' : 'task.failed';
      await this.#log(event, { code, error }, 'error', key);
      if (key !== undefined) {
        const reason = `The crew failed (${code}): ${error instanceof Error ? error.message : String(error)}`;
        await this.#parts.escalateTask.execute({ key, reason });
      }
      await this.#countFailure(error);
    }
  }

  /** A refusal of the crew's own rules says nothing about the world outside, so it does not count. */
  async #countFailure(error: unknown): Promise<void> {
    if (error instanceof DomainError) {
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

function stopsTheShift(error: unknown): boolean {
  return STOPS_THE_SHIFT.test(codeOf(error));
}

function codeOf(error: unknown): string {
  return error instanceof NightShiftError ? error.code : 'UNEXPECTED_ERROR';
}
